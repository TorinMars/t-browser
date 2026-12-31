'use strict';
// T-Browser, main process: the skeleton of item 1.1 (docs/design/browser-app.md, "Phase plan").
// Run it with `npm start` in the repository root (see README.md). Environment variables, all optional:
//   TAGENT_BROWSER_USER_DATA   the folder of the profile (default: ~/Library/Application Support/T-Agent Browser), used by tests
//   TAGENT_BROWSER_START_URL   the page of the first tab (default: a blank page)
//   TAGENT_BROWSER_HEADLESS=1  show no window and no Dock icon (the Playwright smoke test)
// The flag --self-test (scripts/build-browser-app.js runs the packaged app with it): start as usual, check that a window exists, print one
// "T-Browser self-test: ok" line and quit. Use it with TAGENT_BROWSER_USER_DATA pointing at a scratch folder.
const path = require('node:path');
const { app, session, dialog } = require('electron');
const { createBrowser } = require('./window');
const { createDispatcher, installMenu, menuIcon } = require('./menu');
const { createZoomStore, createPrivateZoom } = require('./zoom-store');
const { createPrivateSession, createIconFetcher } = require('./private-session');
const { windowFacade, registerPageIpc, watchTabs } = require('./page-actions');
const { isAllowedUrl } = require('./tab-model');
const { loadSettings, saveSettings } = require('./browser-settings');
const { searchTemplate } = require('./search-engines');
const { ExtensionStore, LIST_FILE } = require('./extension-store');
const { createPermissionPolicy } = require('./permissions');
const { createExtensionHost } = require('./extensions');
const { registerInternalScheme } = require('./internal-pages');
const { createDataHost, openInternal } = require('./data-host');
const { createBridgeHost } = require('./bridge-host'); // item 2.2
const { createBubbles } = require('./bubbles');
const { hostKey } = require('./site-icons');
const { createDiagnostics } = require('./diag-host');
const { createDebugLog } = require('./debug-log-host');
const { createPopup } = require('./popup-menu');
const { createPageMenu } = require('./context-menu');
const { createTabMenus, tabMenuHandlers } = require('./tab-menus');
const { createBookmarkMenus } = require('./bookmark-menus');
const { chosenPaths } = require('./downloads');
const { chromeUserAgent } = require('./user-agent');
const { APP_NAME, DATA_NAME, UPDATER_FOLDER } = require('./app-name');
const { renameLegacyBundle } = require('./rename-bundle');
const { openFileFilters, isFileUrl } = require('./local-files');

registerInternalScheme(); // item 1.5: tagent-browser:// must be declared before the app is ready

// app.getName() stays the old name (app-name.js): the profile folder and the keychain item hang on it. The person sees APP_NAME.
app.setAboutPanelOptions({ applicationName: APP_NAME });

// The profile lives in the app's own folder, never in the folders of the T-Agent engine (its data home): userData is
// ~/Library/Application Support/T-Agent Browser (the productName), and the profile's cookies and storage are in its "Default" folder.
if (process.env.TAGENT_BROWSER_USER_DATA) app.setPath('userData', path.resolve(process.env.TAGENT_BROWSER_USER_DATA));
app.setPath('sessionData', path.join(app.getPath('userData'), 'Default'));
// Pages see Chrome's user agent (user-agent.js). Set before any session or window exists, so every one of them, and the app's own requests
// through a session, use it.
app.userAgentFallback = chromeUserAgent(app.userAgentFallback);

const PROFILE_PARTITION = 'persist:tagent-browser';
const headless = process.env.TAGENT_BROWSER_HEADLESS === '1';
const selfTest = process.argv.includes('--self-test');
// Item 1.6 (links.js): one instance per profile; a second launch hands its links to this one and exits. The self-test takes no lock.
const linkInbox = require('./links').createLinkInbox({ app, argv: process.argv.slice(1), takeLock: !selfTest });

// The browser's own errors and the extensions' are recorded and go to the main engine (diag-host.js; the switch is on the Settings page). Made
// before the app is ready, so an error of the start is in the record too; only by the instance that has the profile.
const diagnostics = linkInbox.owner ? createDiagnostics({
  app, userData: app.getPath('userData'), enabled: loadSettings({ fs: require('node:fs'), dir: app.getPath('userData') }).diagnostics.enabled,
}) : null;

// For now every permission request of a page (camera, microphone, location, notifications, ...) is denied. The per-origin prompt comes in a later item.
function denyPermissions(target) {
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  target.setPermissionCheckHandler(() => false);
  target.setDevicePermissionHandler(() => false);
}

function startUrlFromEnvironment() {
  const url = process.env.TAGENT_BROWSER_START_URL || '';
  return isAllowedUrl(url) ? url : '';
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});

app.whenReady().then(async () => {
  if (!linkInbox.owner) return; // item 1.6: another instance runs
  if (headless && app.dock) app.dock.hide();
  const userData = app.getPath('userData');
  // The first start after an update from 3.9.5 or older: the bundle gets its new file name, and the app starts again (rename-bundle.js).
  // Never in a test run or the self-test.
  if (!headless && !selfTest && !process.env.TAGENT_BROWSER_USER_DATA
    && renameLegacyBundle({ execPath: process.execPath, isPackaged: app.isPackaged, version: app.getVersion(), userData, pid: process.pid })) { app.quit(); return; }
  denyPermissions(session.defaultSession);
  const profile = session.fromPartition(PROFILE_PARTITION);
  diagnostics.watchSession(profile);
  // A web page is asked about or refused by the site host below (site-host.js); the pages of an installed extension get the clipboard permissions
  // their manifest asks for (permissions.js).
  let extensionHost = null;
  let siteHost = null;
  let bridgeRef = null;
  let bubbles = null; // made below; the site and data hosts ask it who a bubble's request is from
  // The session of the private windows (private-session.js): made when the first one opens. The modules below register what they install on it.
  const privateSession = createPrivateSession({
    app, fromPartition: (name, options) => session.fromPartition(name, options), allContents: () => require('electron').webContents.getAllWebContents(),
  });
  diagnostics.setIgnore(contents => privateSession.has(contents)); // nothing of a private window is recorded
  // Its pages are asked as web pages are, with answers of their own; no extension runs there.
  privateSession.onSetup(made => createPermissionPolicy({
    permissionsOf: () => null,
    web: {
      request: (contents, permission, callback, details) => { if (siteHost) siteHost.request(contents, permission, callback, details, true); else callback(false); },
      check: (contents, permission, origin, details) => Boolean(siteHost) && siteHost.check(contents, permission, origin, details, true),
    },
  }).install(made));
  createPermissionPolicy({
    permissionsOf: id => (extensionHost ? extensionHost.manifestPermissions(id) : null),
    web: {
      request: (contents, permission, callback, details) => { if (siteHost) siteHost.request(contents, permission, callback, details); else callback(false); },
      check: (...args) => Boolean(siteHost) && siteHost.check(...args),
    },
  }).install(profile);
  // One settings object for the whole run: what the Settings page changes counts at once in every window.
  const settings = loadSettings({ fs: require('node:fs'), dir: userData });
  const browser = createBrowser({
    session: profile, userDataDir: userData, headless, searchUrl: () => searchTemplate(settings.search),
    privateSession, iconData: createIconFetcher({ current: () => privateSession.current() }),
  });
  browser.registerIpc();
  siteHost = require('./site-host').createSiteHost({
    electron: require('electron'), session: profile, browser, userData, headless, privateSession,
    bubbleSite: event => bubbles?.siteOfSender(event) || null,
    agent: {
      state: contents => (bridgeRef ? bridgeRef.agentState(contents) : { held: false, covered: false }),
      note: (contents, sentence) => { if (bridgeRef) bridgeRef.agentNote(contents, sentence); },
    },
    text: sentence => i18n.t(sentence),
  });
  siteHost.registerIpc();
  // Chrome extension support (item E.1): off unless the setting says so; the list of installed extensions lives in the app's own folder.
  const extensionStore = new ExtensionStore({ fs: require('node:fs'), file: path.join(userData, LIST_FILE), root: path.join(app.getPath('sessionData'), 'Extensions') });
  extensionHost = createExtensionHost({
    session: profile,
    browser,
    store: extensionStore,
    settings,
    saveSettings: next => saveSettings({ fs: require('node:fs'), dir: userData }, next),
    headless,
    openPage: () => { openInternal(browser, 'extensions'); },
  });
  extensionHost.registerIpc();
  // The Language setting, before the menu and the pages are made.
  const i18n = require('./i18n');
  i18n.setLanguage(i18n.effectiveLanguage(settings.language, app.getLocale()));
  require('./language-host').installLanguage({ electron: require('electron'), i18n });
  require('./gestures').installGestures({ electron: require('electron'), session: profile, browser, headless, privateSession });
  // An open Settings page reads the "Default browser" state again afterwards, also when the menu started the change.
  const makeDefault = () => require('./default-browser').makeDefaultBrowser({ execFile: require('node:child_process').execFile, showError: (title, message) => dialog.showErrorBox(i18n.t(title), i18n.t(message)) })
    .finally(() => data?.settingsChanged());
  let bridge = null; // made below; the data host asks it at the moment of a request
  let zoom = null;
  // The person's debug log (debug-log-host.js): off unless switched on, local files only, off again after 24 hours.
  let data = null; // made below
  let updaterRef = null; // likewise
  const debugLog = createDebugLog({
    electron: require('electron'), session: profile, browser, userData, settings, diagnostics, headless,
    saveSettings: next => saveSettings({ fs: require('node:fs'), dir: userData }, next),
    changed: () => data?.settingsChanged(),
  });
  // Item 1.5: bookmarks, history, downloads, the browser's own pages (tagent-browser://) and the menu items that open them.
  data = createDataHost({
    electron: require('electron'), session: profile, browser, userData, settings, headless, privateSession,
    sessionTab: contents => Boolean(bridge) && (bridge.holdsContents(contents) || bridge.ownsContents(contents)),
    holds: contents => Boolean(bridge) && bridge.holdsContents(contents),
    bubbleBookmark: event => bubbles?.bookmarkOfSender(event) || null,
    isAgentDownload: (item, contents) => Boolean(bridge) && bridge.isAgentDownload(item, contents),
    hooks: {
      makeDefault,
      openPairing: () => { if (bridge) bridge.openPairing(); },
      zoomChanged: () => {
        if (!zoom) return;
        const { applyZoom } = require('./page-actions');
        applyZoom({ zoom, shells: browser.allShells });
        applyZoom({ zoom: privateZoom, shells: () => browser.everyShell().filter(shell => shell.private) });
      },
      diagnosticsChanged: on => diagnostics.setEnabled(on),
      debugLogChanged: () => debugLog.apply(),
      debugLogPath: () => debugLog.path(),
      copyDebugLog: () => debugLog.copy(),
      showDebugLog: () => debugLog.show(),
      updatesChanged: () => { if (updaterRef) updaterRef.settingChanged(); },
    },
    saveSettings: next => saveSettings({ fs: require('node:fs'), dir: userData }, next),
    extensionIds: () => extensionStore.list().map(entry => entry.id),
  });
  // The bubbles over the page: page info (the lock), the bookmark bubble (the star, Cmd+D) and tab search (Shift+Cmd+A).
  bubbles = createBubbles({ electron: require('electron'), browser, privateSession, bookmarks: data.stores.bookmarks, sites: siteHost, icons: data.stores.icons });
  // Item 2.2: the bridge to the T-Agent engine (agent sessions drive this browser) and its small pairing window; off in a test run.
  bridge = createBridgeHost({ electron: require('electron'), browser, userData, headless, version: app.getVersion(), session: profile, bookmarks: data.stores.bookmarks });
  bridgeRef = bridge; // the site host asks which tabs a session holds
  diagnostics.connect(bridge.diagnosticsPipe);
  data.onBookmarksChange(() => bridge.bookmarksChanged()); // item E.2: the change goes to the engine
  data.onBookmarksChange(() => bubbles.bookmarksChanged()); // an open folder tree follows
  // The right click menus of pages, tabs and the bookmarks bar (context-menu.js, tab-menus.js, bookmark-menus.js). No menu for a tab an agent session holds.
  const popup = createPopup({ electron: require('electron'), headless });
  const holds = (tabId, contents) => bridge.holds(tabId, contents);
  const pageMenu = createPageMenu({
    electron: require('electron'), browser, popup, settings, holds, savePaths: chosenPaths, headless, downloadsFolder: () => app.getPath('downloads'),
  });
  browser.setPageMenu(pageMenu);
  const tabActions = createTabMenus({ electron: require('electron'), browser, popup, holds });
  createBookmarkMenus({ electron: require('electron'), browser, popup, store: data.stores.bookmarks, treeMenu: bubbles.treeMenuOfSender });
  // The menu bar, find and per-site zoom (item 1.3). Every action acts on the window in front.
  zoom = createZoomStore({ dir: app.getPath('userData'), fs: require('node:fs'), defaultPercent: () => settings.defaultZoom });
  const privateZoom = createPrivateZoom(zoom);
  privateSession.onEnd(() => privateZoom.clear());
  browser.setHeld((_tabId, contents) => bridge.holdsContents(contents) || bridge.ownsContents(contents));
  if (headless) globalThis.__taTest = { tabHost: bridge.tabHost, browser, notices: bridge.notices, attention: bridge.attention }; // for the real-app tests
  // A document the person chose: in File > Open File a new tab of the window in front (also a private one), from Finder of a normal window.
  const links = require('./links');
  const openDocument = (url, { any = false } = {}) => links.openLinkInFront(browser, url, { local: isFileUrl(url), any });
  const chooseFile = async () => {
    const options = { title: i18n.t('Open File'), filters: openFileFilters(i18n.t), properties: ['openFile'] };
    const parent = headless ? null : browser.frontAny()?.win;
    const answer = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    const url = !answer.canceled && answer.filePaths[0] ? require('node:url').pathToFileURL(answer.filePaths[0]).href : '';
    if (url) openDocument(url, { any: true });
  };
  // Updating (updater.js): by itself and with "Check for Updates…"; its checkout and log live outside the profile, in a folder of their own.
  let appMenu = () => {};
  let tellUpdate = () => {};
  const updater = require('./updater').createUpdater({
    dir: path.join(app.getPath('appData'), UPDATER_FOLDER),
    info: { version: app.getVersion(), execPath: process.execPath, isPackaged: app.isPackaged, arch: process.arch, pid: process.pid },
    dialogs: {
      ask: async ({ message, detail, buttons }) => {
        const options = { type: 'info', message, detail, buttons, defaultId: buttons.length - 1, cancelId: 0 };
        const parent = headless ? null : browser.frontAny()?.win;
        return (await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))).response;
      },
      showLog: file => require('electron').shell.showItemInFolder(file),
    },
    quit: () => app.quit(),
    t: text => i18n.t(text),
    progress: fraction => { for (const win of require('electron').BrowserWindow.getAllWindows()) win.setProgressBar(fraction); },
    changed: () => { appMenu(); tellUpdate(); },
    automatic: () => settings.updates.automatic,
    background: !headless && !selfTest && !process.env.TAGENT_BROWSER_USER_DATA, // never in a test run or the self-test
  });
  updaterRef = updater;
  tellUpdate = require('./update-host').installUpdateHost({ ipcMain: require('electron').ipcMain, browser, updater });
  // A build that still runs ends with the app; a version that waits goes into place after it.
  app.on('will-quit', () => { updater.stop(); updater.cancel(); updater.applyOnQuit(); });
  const dispatcher = createDispatcher({
    current: () => windowFacade(browser.frontAny()), // the menu acts on the window in front, of either kind
    zoom,
    privateZoom,
    openWindow: url => browser.openWindow(url ? { startUrl: url } : {}),
    handlers: { checkForUpdates: () => { void updater.check(); }, restartToUpdate: () => { void updater.restartNow(); }, openFile: () => { void chooseFile(); }, makeDefaultBrowser: () => { makeDefault(); }, newWindow: () => { browser.openWindow({}); }, newPrivateWindow: () => { browser.openWindow({ private: true }); }, reopenClosed: () => { browser.reopenClosed(); }, openExtensions: () => { extensionHost.openManager(); }, toggleBookmarksBar: () => { browser.toggleBookmarksBar(); }, ...bridge.menuHandlers, ...data.menuHandlers, ...tabMenuHandlers({ browser, actions: tabActions, pages: pageMenu }), ...siteHost.menuHandlers, ...bubbles.menuHandlers },
  });
  registerPageIpc({ dispatcher, shellOf: browser.everyShellOf });
  watchTabs({ session: profile, zoom, shells: browser.everyShell, privateSession, privateZoom });
  const visitedPages = () => data.stores.history.recent(10);
  // The stored icon of an entry of the History menu; a kind that nativeImage cannot read (SVG, GIF) gives none.
  const withIcon = entry => {
    const icon = data.stores.icons.get(hostKey(entry.url));
    const image = icon && menuIcon(require('electron').nativeImage, icon.data);
    return image ? { ...entry, icon: image } : entry;
  };
  // What the list of visited pages shows, the icons included.
  const visitedKey = visited => JSON.stringify(visited.map(entry => [entry.url, entry.title, data.stores.icons.get(hostKey(entry.url))?.source]));
  let shownVisited = '';
  appMenu = () => {
    const visited = visitedPages();
    shownVisited = visitedKey(visited);
    installMenu(dispatcher, { closedTabs: browser.closedList(10).map(withIcon), visited: visited.map(withIcon), updateState: updater.state(), updateReady: Boolean(updater.waiting()) });
  };
  appMenu();
  // The menu follows the history, at most about once a second, and only when its list of pages changes.
  let menuTimer = null;
  const followHistory = () => {
    menuTimer ||= setTimeout(() => { menuTimer = null; if (visitedKey(visitedPages()) !== shownVisited) appMenu(); }, 1000);
  };
  data.onHistoryChange(followHistory);
  data.onIconsChange(followHistory);
  browser.onClosedChange(() => setImmediate(appMenu));
  i18n.onLanguageChange(appMenu); // the Language setting: the menu bar is built again
  // The last session comes back (windows, tabs, the active tab); the start page of the environment joins it as one more tab.
  const open = () => {
    const startUrl = startUrlFromEnvironment();
    // "On startup": the last session, or the New Tab page.
    if (settings.startup === 'newtab' || !browser.restoreSession({ startUrl })) browser.openWindow({ startUrl });
  };
  // Extensions load before the first window so their content scripts see the restored tabs; a failure here must not stop the browser.
  try { await extensionHost.start(); } catch (error) { console.error('Extension support did not start:', error && error.message); }
  diagnostics.watchExtensions(extensionHost);
  open();
  if (selfTest) {
    // The data name is checked in every built app: another one would start on an empty profile without the keychain key.
    const problem = browser.windowCount() === 0 ? 'no window' : app.getName() !== DATA_NAME ? `the app is named "${app.getName()}", expected "${DATA_NAME}"` : '';
    console.log(problem ? `T-Browser self-test: FAILED, ${problem}` : `T-Browser self-test: ok (app ${app.getVersion()}, electron ${process.versions.electron}, chrome ${process.versions.chrome})`);
    app.exit(problem ? 1 : 0);
    return;
  }
  // Item 1.6: links from other programs and documents from Finder, queued until now.
  linkInbox.attach(url => links.openLinkInFront(browser, url), file => { void links.resolveDocument(file).then(url => { if (url) openDocument(url); }); });
  // A click on the Dock icon: a tab that waits for the person comes to them; else a window when there is none.
  app.on('activate', () => { void bridge.openWaiting().then(opened => { if (!opened && !browser.windowCount()) browser.openWindow({}); }); });
  bridge.start();
  updater.start();
  // The session is written one last time as the app quits, and never again: the windows that close during the quit must not empty it.
  app.on('before-quit', () => { clearTimeout(menuTimer); browser.flushSession(); browser.stopSession(); data.flush(); data.stop(); bridge.stop(); diagnostics.stop(); debugLog.stop(); });
});

// A Mac browser stays running without windows; elsewhere the app quits with its last window.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
