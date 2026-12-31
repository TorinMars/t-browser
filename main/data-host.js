'use strict';
// The browser's data (item 1.5) put together: the stores (bookmarks.js, history.js, downloads.js, site-icons.js), the requests of the UI windows and of the
// browser's own pages (DATA_CHANNELS of ipc-surface.js), the history recording of every top-level navigation, the downloads of the profile, the
// address suggestions, the menu items History / Downloads / Bookmark Manager / Bookmark This Page, and the bookmarks bar flag in the settings file.
// Two layers: createDataApi() is plain logic (one function per channel; tested with real stores in test/browser-app-data.test.js), and
// createDataHost() is the Electron wiring around it. "Data host" in docs/design/browser-app-data.md.
const fs = require('node:fs');
const { DATA_CHANNELS, DATA_EVENT_CHANNEL, DATA_EVENTS, CHROME_CHANNELS, SETTINGS_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { changeSearch, normalizeSearch } = require('./search-engines');
const { createBookmarkStore, BAR } = require('./bookmarks');
const { createHistory, historyFile, recordable } = require('./history');
const { createSiteIcons, createIconCollector, hostKey, dataUrl, siteIconsFile } = require('./site-icons');
const { createDownloadList, watchDownloads } = require('./downloads');
const { suggestions } = require('./suggest');
const { createToolbarHost } = require('./toolbar-host');
const { normalizeSettings, FIELDS } = require('./browser-settings');
const { createChromeImporter, chromeDir } = require('./import-chrome');
const { clearBrowsingData } = require('./clear-data');
const { SITE_CHANNELS } = require('./ipc-surface');
const { isInternalPage, internalPageName, internalPageUrl, ABOUT_BLANK, INTERNAL_NAMES } = require('./tab-model');
const i18n = require('./i18n');
const { ZOOM_LEVELS } = require('./zoom-store');

const str = (value, max = 8192) => (typeof value === 'string' ? value.slice(0, max) : '');
const optionalId = value => (typeof value === 'string' && value ? value.slice(0, 80) : undefined);
const optionalIndex = value => (Number.isInteger(value) ? value : null);

// The hosts a page asks icons for: at most 200 names of at most 255 characters.
const MAX_ICON_HOSTS = 200;
const iconHostList = hosts => (Array.isArray(hosts) ? hosts.slice(0, MAX_ICON_HOSTS).filter(host => typeof host === 'string' && host && host.length <= 255) : []);

// An icon stays only while its host has a history entry or a bookmark. Runs after a removal from either.
function keepSiteIcons(icons, bookmarks, history) {
  if (!icons) return 0;
  const marked = bookmarks.all().filter(record => record.kind === 'bookmark').map(record => hostKey(record.url)).filter(Boolean);
  return icons.keepOnly([...marked, ...history.hosts()]);
}

// The address of the page whose icon may be kept, or '': the conditions of a history visit, in a tab of a normal window. The kind of the tab is
// asked on its own as well, so that nothing of a private tab is ever fetched or written, whatever lists the windows.
function iconPage(browser, contents) {
  if (browser.isPrivateTab?.(contents) || contents.taErrorPage || contents.taLocal) return '';
  if (![...(browser.tabShells || browser.allShells)()].some(each => each.tabs.ownsContents(contents))) return '';
  const url = contents.getURL();
  return recordable(url) ? url : '';
}

// Keeps the icons the tabs name. Electron does not send `page-favicon-updated` again when a tab loads a page whose list of icons equals the last
// one it reported for that tab, so the list is remembered per tab and collected again when a page of the same host has loaded. A list is never
// used for another host. Which pages count is iconPage's decision alone.
function createTabIcons({ browser, collect }) {
  const reported = new Map(); // webContents id -> { host, favicons }
  const keep = (url, favicons) => { collect(url, favicons).catch(() => {}); };
  return {
    named(contents, favicons) {
      reported.set(contents.id, { host: hostKey(contents.getURL()), favicons });
      const url = iconPage(browser, contents);
      if (url) keep(url, favicons);
    },
    loaded(contents) {
      const last = reported.get(contents.id);
      const url = last ? iconPage(browser, contents) : '';
      if (url && hostKey(url) === last.host) keep(url, last.favicons);
    },
    forget(contents) { reported.delete(contents.id); },
  };
}

// The functions behind the channels. Input comes from a page and is checked here; nothing throws on bad input, it answers false / null / [].
function createDataApi({ bookmarks, history, downloads, control, chrome = null, exists = () => true, icons = null }) {
  const target = value => ({ parentId: optionalId(value && value.parentId) || BAR, index: optionalIndex(value && value.index) });
  return {
    [DATA_CHANNELS.bookmarksTree]: () => bookmarks.tree(),
    [DATA_CHANNELS.bookmarksStatus]: () => bookmarks.status(),
    [DATA_CHANNELS.bookmarksBar]: () => bookmarks.children(BAR),
    [DATA_CHANNELS.bookmarksState]: url => { const found = bookmarks.findByUrl(str(url)); return { bookmarked: Boolean(found), id: found ? found.id : null }; },
    [DATA_CHANNELS.bookmarksToggle]: (url, title) => bookmarks.toggle({ url: str(url), title: str(title, 512) }),
    [DATA_CHANNELS.bookmarksAdd]: item => bookmarks.add({ title: str(item && item.title, 512), url: str(item && item.url), ...target(item) }),
    [DATA_CHANNELS.bookmarksAddFolder]: item => bookmarks.addFolder({ title: str(item && item.title, 512), ...target(item) }),
    [DATA_CHANNELS.bookmarksUpdate]: (id, patch) => bookmarks.update(str(id, 80), {
      title: typeof (patch && patch.title) === 'string' ? patch.title : undefined, url: typeof (patch && patch.url) === 'string' ? patch.url : undefined,
    }),
    [DATA_CHANNELS.bookmarksMove]: (id, place) => (optionalId(place && place.parentId) ? bookmarks.move(str(id, 80), { parentId: place.parentId, index: optionalIndex(place.index) }) : null),
    [DATA_CHANNELS.bookmarksRemove]: id => bookmarks.remove(str(id, 80)),
    [DATA_CHANNELS.bookmarksRestore]: ids => bookmarks.restore(Array.isArray(ids) ? ids.slice(0, bookmarks.status().limit).map(id => str(id, 80)) : []),
    [DATA_CHANNELS.bookmarksSearch]: text => bookmarks.search(str(text, 200)),
    [DATA_CHANNELS.importProfiles]: () => (chrome ? chrome.profiles() : []),
    [DATA_CHANNELS.importRun]: options => (chrome ? chrome.run({ profile: str(options && options.profile, 80), bookmarks: Boolean(options && options.bookmarks), history: Boolean(options && options.history) }) : null),
    [DATA_CHANNELS.historyQuery]: options => history.query({ text: str(options && options.text, 200), limit: Number.isInteger(options && options.limit) ? options.limit : undefined, before: Number.isInteger(options && options.before) ? options.before : null }),
    [DATA_CHANNELS.historyRemove]: id => history.removeVisit(id),
    [DATA_CHANNELS.historyClear]: range => history.clear(str(range, 20)),
    // Reading only: a host without a stored icon is not in the answer, and nothing is fetched.
    [DATA_CHANNELS.siteIcons]: hosts => {
      const found = icons ? icons.getMany(iconHostList(hosts)) : {};
      return Object.fromEntries(Object.entries(found).map(([host, icon]) => [host, dataUrl(icon)]));
    },
    [DATA_CHANNELS.downloadsList]: () => downloads.list(exists),
    [DATA_CHANNELS.downloadsPause]: id => control.pause(str(id, 80)),
    [DATA_CHANNELS.downloadsResume]: id => control.resume(str(id, 80)),
    [DATA_CHANNELS.downloadsCancel]: id => control.cancel(str(id, 80)),
    [DATA_CHANNELS.downloadsRetry]: id => control.retry(str(id, 80)),
    [DATA_CHANNELS.downloadsShow]: id => control.showInFolder(str(id, 80)),
    [DATA_CHANNELS.downloadsOpen]: id => control.open(str(id, 80)),
    [DATA_CHANNELS.downloadsRemove]: id => downloads.remove(str(id, 80)),
    [DATA_CHANNELS.downloadsClearFinished]: () => downloads.clearFinished(),
  };
}

// The settings a request may set by name: [its place in the settings file, the check of the value].
const SETTABLE = Object.freeze(['language', 'startup', 'searchSuggestions', 'downloads.askEachTime', 'defaultZoom', 'bookmarksBar', 'diagnostics.enabled', 'debugLog.enabled', 'updates.automatic']);

// The functions behind SETTINGS_CHANNELS. `settings` is the object of browser-settings.js that the whole app shares, so a change counts at once
// for every window; a refused request, or one that cannot be written, leaves the previous choice.
//   extra     () => more of the state the page shows (the download folder in effect, the default browser, the pages that exist)
//   effects   { [key]: value => ... } what a change does at once
//   actions   { chooseFolder(), resetFolder(), makeDefault(), openPairing(), copyDebugLog(), showDebugLog() }: the buttons of the page
function createSettingsApi({ settings, saveSettings, changed = () => {}, extra = () => ({}), effects = {}, actions = {} }) {
  const state = () => {
    const whole = normalizeSettings(settings);
    return {
      search: whole.search, language: whole.language, startup: whole.startup, searchSuggestions: whole.searchSuggestions,
      downloads: whole.downloads, defaultZoom: whole.defaultZoom, bookmarksBar: whole.bookmarksBar, diagnostics: whole.diagnostics, debugLog: whole.debugLog, updates: whole.updates, ...extra(),
    };
  };
  // Writes one setting; false when the file cannot be written (the previous value stays).
  const store = (key, value) => {
    const [top, part] = key.split('.');
    const previous = settings[top];
    settings[top] = part ? { ...previous, [part]: value } : value;
    if (key === 'debugLog.enabled') settings[top] = { enabled: value, since: 0 }; // the 24 hours count from now (debug-log-host.js)
    try { saveSettings(settings); } catch { settings[top] = previous; return false; }
    if (effects[key]) effects[key](value);
    changed();
    return true;
  };
  const failed = () => ({ ok: false, error: 'The setting could not be saved', ...state() });
  return {
    [SETTINGS_CHANNELS.state]: state,
    [SETTINGS_CHANNELS.setSearch]: request => {
      const result = changeSearch(settings.search, request);
      if (!result.ok) return { ok: false, error: result.error, ...state() };
      return store('search', result.search) ? { ok: true, ...state() } : failed();
    },
    [SETTINGS_CHANNELS.set]: (key, value) => {
      const field = SETTABLE.includes(key) && FIELDS.find(item => item.key === key);
      if (!field || field.clean(value) !== value) return { ok: false, error: 'Unknown setting', ...state() };
      return store(key, value) ? { ok: true, ...state() } : failed();
    },
    // The folder comes only from the native dialog of the main process, never from the page.
    [SETTINGS_CHANNELS.chooseFolder]: async event => {
      const chosen = actions.chooseFolder ? await actions.chooseFolder(event) : '';
      if (chosen && !store('downloads.folder', chosen)) return failed();
      return { ok: true, ...state() };
    },
    [SETTINGS_CHANNELS.resetFolder]: () => (store('downloads.folder', '') ? { ok: true, ...state() } : failed()),
    [SETTINGS_CHANNELS.makeDefault]: async () => { if (actions.makeDefault) await actions.makeDefault(); return { ok: true, ...state() }; },
    [SETTINGS_CHANNELS.openPairing]: () => { if (actions.openPairing) actions.openPairing(); return { ok: true, ...state() }; },
    [SETTINGS_CHANNELS.copyDebugLog]: () => ({ ok: true, copied: actions.copyDebugLog ? actions.copyDebugLog() : 0, ...state() }),
    [SETTINGS_CHANNELS.showDebugLog]: () => { if (actions.showDebugLog) actions.showDebugLog(); return { ok: true, ...state() }; },
  };
}

// Several changes within a moment (the progress of a download) become one event.
function createNotifier(send, delayMs = 120) {
  const timers = new Map();
  return name => {
    if (timers.has(name)) return;
    timers.set(name, setTimeout(() => { timers.delete(name); send(name); }, delayMs));
  };
}

// The tab to show for a menu item that opens one of the browser's own pages: the tab that already shows it, else the blank tab in front, else a new tab.
// Always in a normal window (frontWindow), which comes before a private one that is in front.
function openInternal(browser, name) {
  const url = internalPageUrl(name);
  const shell = browser.frontWindow();
  if (!shell) { browser.openWindow({ startUrl: url }); return true; }
  browser.raise?.(shell);
  const { tabs, activeId } = shell.tabs.list();
  const same = tabs.find(tab => internalPageName(tab.url) === name);
  if (same) return shell.tabs.activate(same.id);
  const active = tabs.find(tab => tab.id === activeId);
  if (active && (!active.url || active.url === ABOUT_BLANK)) return Boolean(shell.tabs.navigate(active.id, url));
  return Boolean(shell.tabs.create(url));
}

// A browser page asked for in a private window (tabs.js): by name as above, or a new tab of a normal window when the address says more.
async function openInternalUrl(browser, url) {
  const name = internalPageName(url);
  if (!name || name === 'newtab') return false;
  if (url === internalPageUrl(name)) return openInternal(browser, name);
  const shell = browser.frontWindow() || browser.openWindow({});
  await shell.ready;
  browser.raise?.(shell);
  return Boolean(shell.tabs.create(url, { internal: true }));
}

// History > Clear Browsing Data: the history page with its dialog open (the address the Settings page uses too). The query is kept, which
// opening a page by name would drop.
async function openClearData(browser) {
  const url = `${internalPageUrl('history')}?clear=1`;
  const shell = browser.frontWindow() || browser.openWindow({});
  await shell.ready;
  browser.raise?.(shell);
  const { tabs, activeId } = shell.tabs.list();
  const active = tabs.find(tab => tab.id === activeId);
  const reuse = tabs.find(tab => internalPageName(tab.url) === 'history') || (active && (!active.url || active.url === ABOUT_BLANK) ? active : null);
  if (!reuse) return Boolean(shell.tabs.create(url, { internal: true }));
  shell.tabs.activate(reuse.id);
  shell.tabs.contentsFor(reuse.id)?.loadURL(url).catch(() => {});
  return true;
}

// createDataHost({ electron, session, browser, userData, settings, saveSettings, headless })
//   electron       { app, ipcMain, webContents, shell, Notification }
//   session        the profile's session (history and downloads are the profile's)
//   browser        the window manager (window.js)
//   settings       the object of browser-settings.js; its `bookmarksBar` and `search` are read and written here
// Returns { menuHandlers, stores, flush, stop }; menuHandlers go into createDispatcher({ handlers }).
//   bubbleBookmark (event) => the id of the bookmark when the sender is the bookmark bubble (bubbles.js), else null
//   holds          (webContents) => true when an agent session has that tab: choices of the person are refused from it
//   isAgentDownload  (item, webContents) => true when an agent session started the download
//   hooks          { makeDefault(), openPairing(), zoomChanged(), diagnosticsChanged(on), debugLogChanged(), debugLogPath(), copyDebugLog(), showDebugLog(), updatesChanged() }: what the Settings page's buttons and choices do outside this host
function createDataHost({ electron, session, browser, userData, settings, saveSettings, headless = false, now = Date.now, holds = () => false, isAgentDownload = () => false, hooks = {}, extensionIds = () => [], privateSession = null, sessionTab = holds, bubbleBookmark = () => null }) {
  const { app, ipcMain, webContents, shell, Notification } = electron;
  const { installInternalPages } = require('./internal-pages');

  // Every window of the UI and every page of the browser's own that is open hears "ask again".
  const listeners = () => {
    const out = [];
    for (const each of (browser.everyShell || browser.allShells)()) if (!each.win.isDestroyed() && !each.win.webContents.isDestroyed()) out.push(each.win.webContents);
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed() && contents.session === session && isInternalPage(contents.getURL())) out.push(contents);
    }
    return out;
  };
  const notify = createNotifier(name => { for (const contents of listeners()) contents.send(DATA_EVENT_CHANNEL, { name, payload: {} }); });

  const bookmarkListeners = new Set(); // the sync with the engine (bookmark-sync.js, through bridge-host.js)
  const dropIcons = () => keepSiteIcons(icons, bookmarks, history); // called only after all three stores exist
  const bookmarks = createBookmarkStore({ dir: userData, fs, onRemove: dropIcons, onChange: () => { notify(DATA_EVENTS.bookmarks); for (const listener of bookmarkListeners) listener(); }, onStatus: () => notify(DATA_EVENTS.bookmarks) });
  const historyListeners = new Set(); // the History menu's "Recently Visited"
  const history = createHistory({ file: historyFile(userData), onRemove: dropIcons, onChange: () => { notify(DATA_EVENTS.history); for (const listener of historyListeners) listener(); } });
  const downloads = createDownloadList({ dir: userData, fs, onChange: () => notify(DATA_EVENTS.downloads) });
  const iconListeners = new Set(); // the History menu
  const icons = createSiteIcons({ file: siteIconsFile(userData), now, onChange: () => { notify(DATA_EVENTS.icons); for (const listener of iconListeners) listener(); } });
  const collectIcon = createIconCollector({ store: icons, fetch: (address, options) => session.fetch(address, options), now, visited: host => history.hasHost(host) });

  const tabIcons = createTabIcons({ browser, collect: collectIcon });

  installInternalPages(session);

  const front = () => browser.frontWindow();
  const frontAny = () => (browser.frontAny || browser.frontWindow)();
  const defaultFolder = () => app.getPath('downloads');
  // The person's folder, or the Downloads folder when none is chosen or the chosen one is gone.
  const downloadFolder = () => {
    const chosen = settings.downloads && settings.downloads.folder;
    try { if (chosen && fs.statSync(chosen).isDirectory()) return chosen; } catch { /* gone */ }
    return defaultFolder();
  };
  const control = watchDownloads({
    session,
    list: downloads,
    folder: downloadFolder,
    agentFolder: defaultFolder,
    isAgent: (item, contents) => isAgentDownload(item, contents),
    askEachTime: () => Boolean(settings.downloads && settings.downloads.askEachTime),
    ask: (item, defaultPath, contents) => {
      const options = { defaultPath };
      if (!headless) { item.setSaveDialogOptions(options); return; }
      // A test run has no window to hold a dialog: the synchronous one, which a test replaces.
      const chosen = electron.dialog.showSaveDialogSync(options);
      if (chosen) item.setSavePath(chosen); else item.cancel();
    },
    fs,
    shell,
    Notification: headless ? null : Notification,
    dock: app.dock || null,
    onPrivateDone: () => privateSession?.settled(),
    // The person is not looking at the tab that started it: no window has the focus, or another tab is in front.
    shouldNotify: contents => {
      const each = frontAny();
      return !each || !each.win.isFocused() || each.tabs.activeContents() !== contents;
    },
  });

  // The private session serves the New Tab page alone, saves downloads like the profile's, and forgets their entries when it ends.
  if (privateSession) {
    privateSession.onSetup(made => { installInternalPages(made, { only: ['newtab'] }); control.watchPrivate(made); });
    privateSession.onEnd(() => { downloads.dropPrivate(); });
    privateSession.keepConnectionsWhile(() => control.privateRunning() > 0);
  }

  // The history: every top-level navigation of a tab of the profile. The title arrives after the navigation and is stored on the address.
  const lastVisit = new Map(); // webContents id -> { url, time }
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session !== session) return;
    const owned = () => [...(browser.tabShells || browser.allShells)()].some(each => each.tabs.ownsContents(contents));
    const visit = url => {
      if (!owned()) return;
      const last = lastVisit.get(contents.id);
      const time = now();
      if (last && last.url === url && time - last.time < 3000) return; // a reload or a double event
      lastVisit.set(contents.id, { url, time });
      history.addVisit(url, '', time);
    };
    contents.on('did-navigate', (_navigation, url) => visit(url));
    contents.on('did-navigate-in-page', (_navigation, url, isMainFrame) => { if (isMainFrame) visit(url); });
    contents.on('page-title-updated', (_titleEvent, title) => { if (owned() && !contents.taErrorPage) history.setTitle(contents.getURL(), title); });
    contents.on('page-favicon-updated', (_iconEvent, favicons) => tabIcons.named(contents, favicons));
    contents.on('did-finish-load', () => tabIcons.loaded(contents));
    const { id } = contents;
    contents.once('destroyed', () => { lastVisit.delete(id); tabIcons.forget({ id }); });
  });

  // The bookmarks bar: one profile-wide flag, kept in the settings file.
  browser.setBookmarksBar(settings.bookmarksBar === true);
  browser.onBookmarksBarChange(visible => { settings.bookmarksBar = visible; saveSettings(settings); notify(DATA_EVENTS.settings); });

  const chrome = createChromeImporter({ dir: chromeDir({ env: process.env }), bookmarks, history });
  const api = createDataApi({ bookmarks, history, downloads, control, chrome, icons, exists: file => fs.existsSync(file) });

  // A request counts when it comes from a UI window, or from the main frame of a tab that shows one of the browser's own pages.
  const internalPageOf = event => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) return null;
    if (event.sender.session === session) return internalPageName(frame.url);
    // A private tab counts for its New Tab page and nothing else.
    return privateSession?.owns(event.sender) && internalPageName(frame.url) === 'newtab' ? 'newtab' : null;
  };
  // The New Tab page has its own small group (toolbar-host.js) and none of the data channels.
  const fromInternalPage = event => { const page = internalPageOf(event); return page !== null && page !== 'newtab'; };
  const settingsApi = createSettingsApi({
    settings,
    saveSettings,
    changed: () => notify(DATA_EVENTS.settings),
    extra: () => ({
      downloadFolder: downloadFolder(),
      defaultBrowser: app.isDefaultProtocolClient ? app.isDefaultProtocolClient('http') : null,
      pages: [...INTERNAL_NAMES],
      zoomLevels: [...ZOOM_LEVELS],
      debugLogPath: hooks.debugLogPath ? hooks.debugLogPath() : '',
    }),
    effects: {
      bookmarksBar: visible => browser.setBookmarksBar(visible),
      language: choice => i18n.setLanguage(i18n.effectiveLanguage(choice, app.getLocale())),
      defaultZoom: () => { if (hooks.zoomChanged) hooks.zoomChanged(); },
      'diagnostics.enabled': value => { if (hooks.diagnosticsChanged) hooks.diagnosticsChanged(value); },
      'debugLog.enabled': () => { if (hooks.debugLogChanged) hooks.debugLogChanged(); },
      'updates.automatic': () => { if (hooks.updatesChanged) hooks.updatesChanged(); },
    },
    actions: {
      chooseFolder: async event => {
        const parent = electron.BrowserWindow.getFocusedWindow() || (front() && front().win);
        const options = { title: i18n.t('Download folder'), defaultPath: downloadFolder(), properties: ['openDirectory', 'createDirectory'] };
        const result = await (parent && !headless ? electron.dialog.showOpenDialog(parent, options) : electron.dialog.showOpenDialog(options));
        // The page must still be the Settings page, and still not an agent's, when the person has chosen.
        if (result.canceled || event.sender.isDestroyed() || holds(event.sender)) return '';
        return result.filePaths[0] || '';
      },
      makeDefault: () => (hooks.makeDefault ? hooks.makeDefault() : undefined),
      openPairing: () => { if (hooks.openPairing) hooks.openPairing(); },
      copyDebugLog: () => (hooks.copyDebugLog ? hooks.copyDebugLog() : 0),
      showDebugLog: () => { if (hooks.showDebugLog) hooks.showDebugLog(); },
    },
  });
  // What an agent session's tab may not do: open a downloaded file, or change a setting.
  const refuse = event => { if (holds(event.sender)) throw new Error('Not allowed'); };
  // A request of a UI window, also of a private one (its toolbar, its bookmarks bar and its suggestions work as in any window).
  const uiShell = event => (browser.everyShellOf || browser.shellOf)(event);
  // The bookmark bubble changes the one bookmark it shows, nothing else.
  const bubbleChannels = [DATA_CHANNELS.bookmarksUpdate, DATA_CHANNELS.bookmarksMove, DATA_CHANNELS.bookmarksRemove];
  const fromBubble = (event, channel, id) => bubbleChannels.includes(channel) && typeof id === 'string' && bubbleBookmark(event) === id;
  function registerIpc() {
    for (const [channel, run] of Object.entries(api)) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!uiShell(event) && !fromBubble(event, channel, args[0]) && !fromInternalPage(event)) throw new Error('Not allowed');
        if (channel === DATA_CHANNELS.downloadsOpen) refuse(event);
        // A tab of an agent session does not get the downloads of private windows: it must not learn that there is one.
        if (channel === DATA_CHANNELS.downloadsList && sessionTab(event.sender)) return run(...args).filter(entry => !entry.private);
        return run(...args);
      });
    }
    for (const [channel, run] of Object.entries(settingsApi)) {
      ipcMain.handle(channel, (event, ...args) => {
        if (internalPageOf(event) !== 'settings') throw new Error('Not allowed');
        if (channel !== SETTINGS_CHANNELS.state) refuse(event);
        return channel === SETTINGS_CHANNELS.chooseFolder ? run(event) : run(...args);
      });
    }
    ipcMain.handle(SITE_CHANNELS.clear, (event, options) => {
      if (internalPageOf(event) !== 'history' || holds(event.sender)) throw new Error('Not allowed');
      return clearBrowsingData(options && typeof options === 'object' ? options : {}, { history, downloads, session, extensionIds, now });
    });
    // UI windows only: the suggestions.
    ipcMain.handle(CHROME_CHANNELS.suggest, (event, text) => {
      if (!uiShell(event)) throw new Error('Not allowed');
      return suggestions({ text: str(text, 200), bookmarks, history });
    });
    createToolbarHost({
      electron, browser, settings, saveSettings, headless, bookmarks, history, control, internalPageOf, holds,
      openPage: name => openInternal(browser, name), downloadsSeen: () => notify(DATA_EVENTS.downloads), icons,
    });
  }
  registerIpc();
  browser.setInternalOpener?.(url => { void openInternalUrl(browser, url); });

  const menuHandlers = {
    openSettings: () => { openInternal(browser, 'settings'); },
    openHistory: () => { openInternal(browser, 'history'); },
    openDownloads: () => { openInternal(browser, 'downloads'); },
    openBookmarks: () => { openInternal(browser, 'bookmarks'); },
    openImport: () => { openInternal(browser, 'import'); },
    clearBrowsingData: () => { void openClearData(browser); },
    // Cmd+D: bookmarks the page in front (when it is bookmarked already, it is only edited) and opens the bubble at the star (the window's page
    // knows where that is).
    bookmarkThisPage: () => {
      const each = frontAny();
      if (!each) return;
      const { tabs, activeId } = each.tabs.list();
      const tab = tabs.find(item => item.id === activeId);
      if (!tab) return;
      const added = !bookmarks.findByUrl(tab.url) && Boolean(bookmarks.add({ title: tab.title, url: tab.url, parentId: BAR }));
      if (!each.win.webContents.isDestroyed?.()) each.win.webContents.send?.(COMMAND_CHANNEL, { name: COMMANDS.bookmarkBubble, payload: { added } });
    },
  };

  return {
    menuHandlers,
    stores: { bookmarks, history, downloads, icons },
    onBookmarksChange: listener => { bookmarkListeners.add(listener); },
    onHistoryChange: listener => { historyListeners.add(listener); },
    onIconsChange: listener => { iconListeners.add(listener); },
    settingsChanged: () => notify(DATA_EVENTS.settings),
    control,
    flush: () => { downloads.flush(); },
    stop: () => { history.close(); icons.close(); },
  };
}

module.exports = { createDataApi, keepSiteIcons, iconPage, createTabIcons, createSettingsApi, createNotifier, openInternal, openInternalUrl, openClearData, createDataHost };
