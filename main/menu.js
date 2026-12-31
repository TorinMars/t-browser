'use strict';
// The Mac menu bar of T-Browser (item 1.3, "Menu and shortcuts" in docs/design/browser-app-shell.md).
// Three layers, so almost all of it is testable without Electron (test/browser-app-menu.test.js):
//   1. buildTemplate(): the menu as plain data. Each item has an id, a label, an accelerator and either a standard `role` or an `action` name.
//      No Electron import happens in this layer.
//   2. createDispatcher(deps): turns an action name into work on the focused browser window, through small injected objects
//      (the tabs of the window, the active tab's web contents, the zoom store, a way to tell the UI). Also pure.
//   3. installMenu(): the thin Electron part: builds the Menu from the template and sends every click to the dispatcher.
const { APP_NAME } = require('./app-name');
const { hostOf, stepZoom, createPrivateZoom, DEFAULT_ZOOM } = require('./zoom-store');
const { isFileUrl } = require('./local-files');
const { NEW_TAB_URL } = require('./tab-model');
const i18n = require('./i18n');

// Every action name a menu item can send. The dispatcher has a handler for each one (the test checks both directions).
const ACTIONS = Object.freeze([
  'newTab', 'newWindow', 'newPrivateWindow', 'reopenClosed', 'openLocation', 'openFile', 'closeTab', 'closeWindow', 'print',
  'openSettings', 'find', 'findNext', 'findPrevious',
  'reload', 'forceReload', 'stop', 'actualSize', 'zoomIn', 'zoomOut', 'devTools', 'javaScriptConsole', 'clearBrowsingData', 'openVisited',
  'back', 'forward', 'home', 'bookmarkThisPage', 'toggleBookmarksBar', 'openHistory', 'openDownloads', 'openBookmarks', 'openImport',
  'selectNextTab', 'selectPreviousTab', 'selectTab', 'selectLastTab', 'openExtensions', 'openPairing', 'help', 'makeDefaultBrowser',
  'siteSettings', 'checkForUpdates', 'restartToUpdate',
  // Tabs and pages (tab-menus.js replaces these through `handlers`).
  'savePage', 'viewSource', 'duplicateTab', 'pinTab', 'muteTab', 'reopenClosedEntry', 'searchTabs',
]);

// Items that keep a second shortcut: Electron gives an item one accelerator, so the second one is a hidden twin (macOS runs a hidden item's
// accelerator when acceleratorWorksWhenHidden is set).
const twin = (id, accelerator, action, args) => ({ id, label: id, accelerator, action, ...(args ? { args } : {}), hidden: true });

// A title (else the address) as a menu label: the person's own text, cut, with "&" kept as it is.
const pageLabel = entry => String(entry.title || entry.url).slice(0, 60).replace(/&/g, '&&');

// The picture of an entry's site, when it has one (menuIcon below).
const iconOf = entry => (entry.icon ? { icon: entry.icon } : {});

// Tabs and pages: Save Page As, View Source, Duplicate, Pin and Mute, and the closed tabs and visited pages of the History menu. Added to the
// template below.
function addTabItems(template, closedTabs, visited) {
  const menu = id => template.find(item => item.id === id).submenu;
  const insert = (items, afterId, ...added) => { items.splice(items.findIndex(item => item.id === afterId) + 1, 0, ...added); };
  insert(menu('file'), 'openLocation', { id: 'savePage', label: 'Save Page As\u2026', accelerator: 'CmdOrCtrl+S', action: 'savePage' });
  insert(menu('view'), 'devTools', { id: 'viewSource', label: 'View Source', accelerator: 'Alt+CmdOrCtrl+U', action: 'viewSource' });
  insert(menu('window'), 'selectLastTab',
    { id: 'sepTabActions', type: 'separator' },
    { id: 'duplicateTab', label: 'Duplicate Tab', action: 'duplicateTab' },
    { id: 'pinTab', label: 'Pin or Unpin Tab', action: 'pinTab' },
    { id: 'muteTab', label: 'Mute or Unmute Tab', action: 'muteTab' });
  const closed = closedTabs.slice(0, 10).map((entry, back) => ({
    id: `closedTab${back}`, user: true, label: pageLabel(entry), action: 'reopenClosedEntry', args: [back], ...iconOf(entry),
  }));
  menu('history').push({ id: 'sepClosed', type: 'separator' }, ...(closed.length
    ? [{ id: 'recentlyClosed', label: 'Recently Closed', submenu: closed }]
    : [{ id: 'recentlyClosed', label: 'No Recently Closed Tabs', action: 'reopenClosedEntry', enabled: false }]));
  const pages = visited.slice(0, 10).map((entry, at) => ({ id: `visitedPage${at}`, user: true, label: pageLabel(entry), action: 'openVisited', args: [entry.url], ...iconOf(entry) }));
  menu('history').push(...(pages.length
    ? [{ id: 'recentlyVisited', label: 'Recently Visited', submenu: pages }]
    : [{ id: 'recentlyVisited', label: 'No Recently Visited Pages', action: 'openVisited', enabled: false }]));
  return template;
}

// "Check for Updates\u2026", off while a check or an update runs, with what runs as its label.
function updateItem(state) {
  const label = state === 'checking' ? 'Checking for Updates\u2026' : state === 'updating' ? 'Updating\u2026' : 'Check for Updates\u2026';
  return { id: 'checkForUpdates', label, action: 'checkForUpdates', ...(state === 'idle' ? {} : { enabled: false }) };
}

// "Restart to Update", only while a built version waits.
const restartItems = ready => (ready ? [{ id: 'restartToUpdate', label: 'Restart to Update', action: 'restartToUpdate' }] : []);

// The menu as data. Item fields: id (unique), label, accelerator, role | action (+ args), hidden, type: 'separator', submenu.
function buildTemplate({ appName = APP_NAME, closedTabs = [], visited = [], updateState = 'idle', updateReady = false } = {}) {
  const sep = id => ({ id, type: 'separator' });
  const tabByNumber = [1, 2, 3, 4, 5, 6, 7, 8].map(n => twin(`selectTab${n}`, `CmdOrCtrl+${n}`, 'selectTab', [n - 1]));
  return addTabItems([
    {
      id: 'app', label: appName, submenu: [
        { id: 'about', label: `About ${appName}`, role: 'about' },
        updateItem(updateState), // updater.js
        ...restartItems(updateReady),
        sep('sepAppSettings'),
        { id: 'settings', label: 'Settings\u2026', accelerator: 'CmdOrCtrl+,', action: 'openSettings' }, // tagent-browser://settings
        { id: 'siteSettings', label: 'Site Settings\u2026', action: 'siteSettings' }, // tagent-browser://site-settings (site-host.js)
        { id: 'makeDefaultBrowser', label: 'Make T-Browser the Default Browser\u2026', action: 'makeDefaultBrowser' }, // item 1.6
        { id: 'importChrome', label: 'Import from Chrome\u2026', action: 'openImport' }, // item E.2: tagent-browser://import
        sep('sepAppServices'),
        { id: 'services', label: 'Services', role: 'services' },
        sep('sepAppHide'),
        { id: 'hide', label: `Hide ${appName}`, role: 'hide' },
        { id: 'hideOthers', label: 'Hide Others', role: 'hideOthers' },
        { id: 'unhide', label: 'Show All', role: 'unhide' },
        sep('sepAppQuit'),
        { id: 'quit', label: `Quit ${appName}`, role: 'quit' },
      ],
    },
    {
      id: 'file', label: 'File', submenu: [
        { id: 'newTab', label: 'New Tab', accelerator: 'CmdOrCtrl+T', action: 'newTab' },
        { id: 'newWindow', label: 'New Window', accelerator: 'CmdOrCtrl+N', action: 'newWindow' }, // waits for item 1.2
        { id: 'newPrivateWindow', label: 'New Private Window', accelerator: 'CmdOrCtrl+Shift+N', action: 'newPrivateWindow' },
        { id: 'reopenClosed', label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', action: 'reopenClosed' }, // waits for item 1.2
        { id: 'openLocation', label: 'Open Location\u2026', accelerator: 'CmdOrCtrl+L', action: 'openLocation' },
        { id: 'openFile', label: 'Open File\u2026', accelerator: 'CmdOrCtrl+O', action: 'openFile' },
        sep('sepFileClose'),
        { id: 'closeTab', label: 'Close Tab', accelerator: 'CmdOrCtrl+W', action: 'closeTab' },
        { id: 'closeWindow', label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', action: 'closeWindow' },
        sep('sepFilePrint'),
        { id: 'print', label: 'Print\u2026', accelerator: 'CmdOrCtrl+P', action: 'print' },
      ],
    },
    {
      id: 'edit', label: 'Edit', submenu: [
        { id: 'undo', label: 'Undo', role: 'undo' },
        { id: 'redo', label: 'Redo', role: 'redo' },
        sep('sepEditClipboard'),
        { id: 'cut', label: 'Cut', role: 'cut' },
        { id: 'copy', label: 'Copy', role: 'copy' },
        { id: 'paste', label: 'Paste', role: 'paste' },
        { id: 'pasteAndMatchStyle', label: 'Paste and Match Style', role: 'pasteAndMatchStyle' },
        { id: 'delete', label: 'Delete', role: 'delete' },
        { id: 'selectAll', label: 'Select All', role: 'selectAll' },
        sep('sepEditFind'),
        { id: 'find', label: 'Find\u2026', accelerator: 'CmdOrCtrl+F', action: 'find' },
        { id: 'findNext', label: 'Find Next', accelerator: 'CmdOrCtrl+G', action: 'findNext' },
        { id: 'findPrevious', label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', action: 'findPrevious' },
        sep('sepEditSpeech'),
        // macOS adds "Start Dictation" and "Emoji & Symbols" to a menu called Edit by itself.
        { id: 'speech', label: 'Speech', submenu: [
          { id: 'startSpeaking', label: 'Start Speaking', role: 'startSpeaking' },
          { id: 'stopSpeaking', label: 'Stop Speaking', role: 'stopSpeaking' },
        ] },
      ],
    },
    {
      id: 'view', label: 'View', submenu: [
        { id: 'reload', label: 'Reload This Page', accelerator: 'CmdOrCtrl+R', action: 'reload' },
        { id: 'forceReload', label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', action: 'forceReload' },
        { id: 'stop', label: 'Stop', accelerator: 'CmdOrCtrl+.', action: 'stop' },
        sep('sepViewZoom'),
        { id: 'actualSize', label: 'Actual Size', accelerator: 'CmdOrCtrl+0', action: 'actualSize' },
        { id: 'zoomIn', label: 'Zoom In', accelerator: 'CmdOrCtrl+=', action: 'zoomIn' },
        twin('zoomInPlus', 'CmdOrCtrl+Plus', 'zoomIn'),
        { id: 'zoomOut', label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', action: 'zoomOut' },
        sep('sepViewFullScreen'),
        { id: 'fullScreen', label: 'Enter Full Screen', accelerator: 'Ctrl+CmdOrCtrl+F', role: 'togglefullscreen' },
        sep('sepViewDev'),
        { id: 'devTools', label: 'Developer Tools', accelerator: 'Alt+CmdOrCtrl+I', action: 'devTools' },
        { id: 'javaScriptConsole', label: 'JavaScript Console', accelerator: 'Alt+CmdOrCtrl+J', action: 'javaScriptConsole' },
      ],
    },
    {
      id: 'history', label: 'History', submenu: [
        // Cmd+Left / Cmd+Right are Back / Forward too, but not as accelerators: they are handled in tabs.js and the UI page, only outside editable fields.
        { id: 'back', label: 'Back', accelerator: 'CmdOrCtrl+[', action: 'back' },
        { id: 'forward', label: 'Forward', accelerator: 'CmdOrCtrl+]', action: 'forward' },
        sep('sepHistoryHome'),
        { id: 'home', label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', action: 'home' }, // a placeholder start page
        sep('sepHistoryAll'),
        { id: 'showHistory', label: 'Show Full History', accelerator: 'CmdOrCtrl+Y', action: 'openHistory' }, // item 1.5: tagent-browser://history
        { id: 'clearBrowsingData', label: 'Clear Browsing Data\u2026', accelerator: 'CmdOrCtrl+Shift+Backspace', action: 'clearBrowsingData' },
      ],
    },
    {
      id: 'bookmarks', label: 'Bookmarks', submenu: [
        { id: 'bookmarkThisPage', label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', action: 'bookmarkThisPage' }, // item 1.5: data-host.js
        { id: 'bookmarkManager', label: 'Bookmark Manager', accelerator: 'Alt+CmdOrCtrl+B', action: 'openBookmarks' }, // item 1.5: tagent-browser://bookmarks
        { id: 'toggleBookmarksBar', label: 'Show Bookmarks Bar', accelerator: 'CmdOrCtrl+Shift+B', action: 'toggleBookmarksBar' }, // item 1.4; the window manager replaces the handler
      ],
    },
    {
      id: 'window', label: 'Window', role: 'window', submenu: [
        { id: 'minimize', label: 'Minimize', role: 'minimize' },
        { id: 'zoomWindow', label: 'Zoom', role: 'zoom' },
        { id: 'searchTabs', label: 'Search Tabs\u2026', accelerator: 'CmdOrCtrl+Shift+A', action: 'searchTabs' }, // bubbles.js
        sep('sepWindowTabs'),
        { id: 'selectNextTab', label: 'Select Next Tab', accelerator: 'Ctrl+Tab', action: 'selectNextTab' },
        twin('selectNextTabArrow', 'Alt+CmdOrCtrl+Right', 'selectNextTab'),
        { id: 'selectPreviousTab', label: 'Select Previous Tab', accelerator: 'Ctrl+Shift+Tab', action: 'selectPreviousTab' },
        twin('selectPreviousTabArrow', 'Alt+CmdOrCtrl+Left', 'selectPreviousTab'),
        ...tabByNumber,
        twin('selectLastTab', 'CmdOrCtrl+9', 'selectLastTab'),
        sep('sepWindowDownloads'),
        { id: 'downloads', label: 'Downloads', accelerator: 'CmdOrCtrl+Shift+J', action: 'openDownloads' }, // item 1.5: tagent-browser://downloads
        sep('sepWindowExtensions'),
        { id: 'extensions', label: 'Extensions', action: 'openExtensions' }, // Chrome puts Extensions in the Window menu; the page is extensions.js (item E.1)
        { id: 'pairing', label: 'T-Agent Connection\u2026', action: 'openPairing' }, // item 2.2: pair with T-Agent, its state (bridge-host.js)
        sep('sepWindowFront'),
        { id: 'front', label: 'Bring All to Front', role: 'front' },
      ],
    },
    {
      id: 'help', label: 'Help', role: 'help', submenu: [
        { id: 'helpPlaceholder', label: `${appName} Help`, action: 'help' }, // a placeholder until there is a help page
      ],
    },
  ], closedTabs, visited);
}

// Every item of the template, submenus flattened, in order.
function flattenTemplate(items) {
  const out = [];
  for (const item of items) {
    out.push(item);
    if (item.submenu) out.push(...flattenTemplate(item.submenu));
  }
  return out;
}

// What the dispatcher needs, all injected:
//   current()    the focused browser window, or null: { tabs, contents(), send(name, payload), close() }
//                  tabs      the tab operations of tabs.js (create, close, activate, back, forward, reload, list)
//                  contents  () => the active tab's web contents, or null
//                  send      tells the window's own UI something (COMMANDS of ipc-surface.js)
//   zoom         the zoom store of zoom-store.js
//   privateZoom  the zoom of a private window (nothing of it is saved)
//   openWindow   () => opens a browser window (used by New Tab when no window is open)
//   handlers     optional replacements of single handlers: item 1.2 passes newWindow and reopenClosed here when it is merged
function createDispatcher({ current, zoom, privateZoom = createPrivateZoom(zoom), openWindow = () => {}, handlers = {} }) {
  const lastFind = new WeakMap(); // window -> the text last searched (Find Next uses it)

  const onWindow = run => (...args) => {
    const shell = current();
    return shell ? run(shell, ...args) : undefined;
  };
  const onTab = run => onWindow((shell, ...args) => {
    const contents = shell.contents();
    return contents ? run(contents, shell, ...args) : undefined;
  });

  function applyZoom(contents, percent) {
    contents.setZoomFactor(percent / 100);
    return percent;
  }
  const zoomBy = direction => onTab((contents, shell) => {
    const url = contents.getURL();
    const host = hostOf(url);
    if (!host && !isFileUrl(url)) return undefined; // about:blank and the like have no site to remember a level for
    // A local file zooms too; its level is not remembered.
    const next = () => (direction === 0 ? 100 : stepZoom(Math.round(contents.getZoomFactor() * 100), direction));
    const levels = shell.private ? privateZoom : zoom;
    const percent = applyZoom(contents, !host ? next() : direction === 0 ? levels.reset(host) : levels.step(host, direction));
    shell.send('zoom', { percent }); // the UI's zoom indicator (item 1.4)
    return percent;
  });

  const activeId = shell => shell.tabs.list().activeId;
  const selectByIndex = (shell, index) => {
    const { tabs } = shell.tabs.list();
    const tab = tabs[index];
    return tab ? shell.tabs.activate(tab.id) : false;
  };
  const selectRelative = step => onWindow(shell => {
    const { tabs, activeId: id } = shell.tabs.list();
    if (tabs.length < 2) return false;
    const at = tabs.findIndex(tab => tab.id === id);
    return shell.tabs.activate(tabs[(at + step + tabs.length) % tabs.length].id);
  });
  const findStep = forward => onWindow(shell => {
    const text = lastFind.get(shell) || '';
    const contents = shell.contents();
    if (text && contents) contents.findInPage(text, { forward, findNext: true });
    shell.send('openFind', { text, search: false }); // the bar shows (and takes the keyboard) either way
  });

  const table = {
    // Item 1.2 replaces these two (its handlers are passed in `handlers`). Until then they do nothing: item 1.1 has one window and no closed-tab stack.
    newWindow: () => {},
    reopenClosed: () => {},
    newPrivateWindow: () => {}, // replaced in index.js through `handlers`

    newTab: () => { const shell = current(); if (shell) shell.tabs.create(''); else openWindow(); },
    openLocation: onWindow(shell => shell.send('focusAddress', {})),
    closeTab: onWindow(shell => shell.tabs.close(activeId(shell), { ask: true })),
    closeWindow: onWindow(shell => shell.close()),
    print: onTab(contents => contents.print()),
    openSettings: () => {}, // replaced by the data host (data-host.js) through `handlers`
    openFile: () => {}, // replaced in index.js through `handlers`
    find: onWindow(shell => shell.send('openFind', { text: lastFind.get(shell) || '', search: false })),
    findNext: findStep(true),
    findPrevious: findStep(false),

    reload: onWindow(shell => shell.tabs.reload(activeId(shell))),
    forceReload: onTab(contents => contents.reloadIgnoringCache()),
    stop: onTab(contents => contents.stop()),
    actualSize: zoomBy(0),
    zoomIn: zoomBy(1),
    zoomOut: zoomBy(-1),
    devTools: onTab(contents => {
      if (contents.isDevToolsOpened()) contents.closeDevTools(); else contents.openDevTools({ mode: 'detach' });
    }),

    // The developer tools with the Console in front (also when they are open already).
    javaScriptConsole: onTab(contents => {
      const show = () => { contents.devToolsWebContents?.executeJavaScript('DevToolsAPI.showPanel("console")').catch(() => {}); };
      if (contents.isDevToolsOpened()) { show(); return; }
      contents.once('devtools-opened', show);
      contents.openDevTools({ mode: 'detach' });
    }),
    clearBrowsingData: () => {}, // replaced by the data host (data-host.js) through `handlers`
    openVisited: url => { if (!url) return; const shell = current(); if (shell) shell.tabs.create(url); else openWindow(url); },

    back: onWindow(shell => shell.tabs.back(activeId(shell))),
    forward: onWindow(shell => shell.tabs.forward(activeId(shell))),
    home: onWindow(shell => shell.tabs.navigate(activeId(shell), NEW_TAB_URL)), // the New Tab page
    bookmarkThisPage: () => {}, // replaced by the data host (data-host.js, item 1.5) through `handlers`
    searchTabs: () => {}, // replaced by the bubbles (bubbles.js) through `handlers`
    openHistory: () => {}, // likewise
    openDownloads: () => {}, // likewise
    openBookmarks: () => {}, // likewise
    openImport: () => {}, // likewise
    toggleBookmarksBar: () => {}, // replaced by the window manager (window.js) through `handlers`

    selectNextTab: selectRelative(1),
    selectPreviousTab: selectRelative(-1),
    selectTab: onWindow((shell, index) => selectByIndex(shell, index)),
    selectLastTab: onWindow(shell => selectByIndex(shell, shell.tabs.list().tabs.length - 1)),
    openExtensions: () => {}, // replaced by the extension host (extensions.js, item E.1) through `handlers`
    siteSettings: () => {}, // replaced by the site host (site-host.js) through `handlers`
    openPairing: () => {}, // replaced by the bridge host (bridge-host.js, item 2.2) through `handlers`
    help: () => {}, // a placeholder until there is a help page
    checkForUpdates: () => {}, // replaced in index.js (updater.js) through `handlers`
    restartToUpdate: () => {}, // likewise
    savePage: () => {}, // these six are replaced by tab-menus.js through `handlers`
    viewSource: () => {},
    duplicateTab: () => {},
    pinTab: () => {},
    muteTab: () => {},
    reopenClosedEntry: () => {},
    makeDefaultBrowser: () => {}, // replaced in index.js (item 1.6, default-browser.js) through `handlers`
  };
  Object.assign(table, handlers);

  return {
    dispatch(action, ...args) {
      if (!Object.prototype.hasOwnProperty.call(table, action)) throw new Error(`Unknown menu action: ${String(action)}`);
      return table[action](...args);
    },
    handles: action => Object.prototype.hasOwnProperty.call(table, action),
    // The find bar of the UI: text typed (or Enter, Shift+Enter) and Escape.
    find(shell, text, { forward = true, findNext = false } = {}) {
      const contents = shell.contents();
      if (!contents) return false;
      const value = String(text ?? '').slice(0, 500);
      lastFind.set(shell, value);
      if (!value) { contents.stopFindInPage('clearSelection'); return true; }
      contents.findInPage(value, { forward, findNext });
      return true;
    },
    stopFind(shell) {
      const contents = shell.contents();
      if (!contents) return false;
      contents.stopFindInPage('clearSelection');
      contents.focus();
      return true;
    },
    // Item 1.4: the zoom indicator of the UI.
    zoomPercent(shell) {
      const contents = shell.contents();
      return contents ? Math.round(contents.getZoomFactor() * 100) : DEFAULT_ZOOM;
    },
    resetZoom(shell) {
      table.actualSize();
      return this.zoomPercent(shell);
    },
    DEFAULT_ZOOM,
  };
}

// Electron's menu wants role/accelerator/label/submenu; our own fields (id is kept, action and args are ours) become a click handler.
function toElectronItems(items, dispatch, t = text => text) {
  return items.map(item => {
    if (item.type === 'separator') return { type: 'separator', id: item.id };
    // A closed tab's title is the person's own text and is not translated.
    const out = { id: item.id, label: item.user ? item.label : t(item.label) };
    if (item.enabled === false) out.enabled = false;
    if (item.role) out.role = item.role;
    if (item.accelerator) out.accelerator = item.accelerator;
    if (item.icon) out.icon = item.icon;
    if (item.hidden) { out.visible = false; out.acceleratorWorksWhenHidden = true; }
    if (item.action) out.click = () => { dispatch(item.action, ...(item.args || [])); };
    if (item.submenu) out.submenu = toElectronItems(item.submenu, dispatch, t);
    return out;
  });
}

// A stored site icon as a 16 px menu picture, or null. nativeImage reads PNG and JPEG; the whole picture is kept for a sharp Retina menu.
function menuIcon(nativeImage, data) {
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) return null;
  return nativeImage.createFromBuffer(data, { scaleFactor: image.getSize().width / 16 });
}

// The Electron part: builds and sets the application menu. `dispatcher` is createDispatcher(...).
function installMenu(dispatcher, { appName, closedTabs, visited, updateState, updateReady } = {}) {
  const { Menu } = require('electron');
  const menu = Menu.buildFromTemplate(toElectronItems(buildTemplate({ appName, closedTabs, visited, updateState, updateReady }), dispatcher.dispatch, i18n.t));
  Menu.setApplicationMenu(menu);
  return menu;
}

module.exports = { ACTIONS, buildTemplate, flattenTemplate, createDispatcher, toElectronItems, installMenu, menuIcon };
