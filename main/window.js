'use strict';
// The browser's windows. One window = a BrowserWindow whose own page is the browser's UI (the strip with the tabs and the address field,
// sandboxed, with the strict preload) and whose tabs are WebContentsViews stacked below that strip (tabs.js). This file is the window
// manager: it knows every window, so a tab can move between windows, it keeps the closed-tab stack and writes the session file, and it
// answers the IPC requests (ipc-surface.js) of the UI windows.
// Private windows ('Private windows' in docs/design/browser-app-private.md) fail closed here: allShells(), frontWindow(), shellOf(), the tab
// events, the extension host and the session file see the normal windows only. A caller sees a private one only through everyShell(),
// frontAny() or everyShellOf(), which it has to ask for.
// The quiet browser ('The background place' in docs/design/browser-app-shell.md): the tabs of agent sessions live in one window that is never
// shown (the background shell). allShells(), frontWindow(), everyShell(), the session file, the closed-tab stack and the extension host leave
// it out; what must work with every tab an agent can have asks tabShells() or anyShells().
// Item 1.4: the UI is the React page built by scripts/build-browser-ui.js (ui/dist/); this file only adds the bookmarks bar's height.
// "Phase 1 in detail" (windows and tabs) in docs/design/browser-app.md and "Process model" in docs/design/browser-app-shell.md.
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, ipcMain, screen } = require('electron');
const { createTabs } = require('./tabs');
const { titleBarOptions, windowButtonsInStrip } = require('./title-bar');
const { CHANNELS, EVENT_CHANNEL, EVENTS, CHROME_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { isFileUrl } = require('./local-files');
const { ClosedTabStack, resolveReopen, buildSnapshot, boundsOnScreen, SessionStore, createSaver } = require('./session-restore');

// The height of the UI strip (tab strip 40 + toolbar 40) in px, and of the bookmarks bar under it when shown. ui/ draws exactly this much.
const TOP_INSET = 80;
const BOOKMARKS_BAR_HEIGHT = 32;
const UI_PAGE = path.join(__dirname, '..', 'ui', 'dist', 'index.html');
const SESSION_FILE = 'session.json';
const WINDOW_SIZE = Object.freeze({ width: 1200, height: 800 });
// A window that is not placed anywhere starts this far below and to the right of the one in front.
const CASCADE = 24;
// The ids of private windows and tabs come from ranges of their own: an agent session, which sees the ids of normal ones, must not learn from
// a gap that there is a private window.
const PRIVATE_WINDOW_IDS = 1_000_000;
const PRIVATE_TAB_IDS = 1_000_000_000;
const BACKGROUND = '#121212';
const PRIVATE_BACKGROUND = '#1c1229';
// The background window: its tabs have the room a default window gives a page.
const BACKGROUND_SIZE = Object.freeze({ width: 1200, height: 800 });
// A window counts as being typed in for this long after a key press: a tab that joins it then is not switched to.
const TYPING_MS = 2500;

const isId = value => Number.isInteger(value);
const isPoint = value => Boolean(value) && Number.isInteger(value.x) && Number.isInteger(value.y);

// createBrowser({ session, userDataDir, headless, saveDelayMs })
//   session      the profile's session (every tab of every window shares it)
//   userDataDir  where session.json is written (the app's own folder, never the T-Agent engine's)
//   searchUrl    () => the address with %s that typed words are searched with, asked at each search (search-engines.js)
//   privateSession  private-session.js; without it no private window opens
//   iconData        (url) => the icon of a private tab as a data: address (private-session.js createIconFetcher)
// Returns the window manager: openWindow, restoreSession, reopenClosed, registerIpc, flushSession, stopSession and a few readers.
function createBrowser({ session, userDataDir, headless = false, saveDelayMs = 400, searchUrl, privateSession = null, iconData = null }) {
  const shells = new Map(); // the UI webContents id -> { id, win, tabs, private }
  const tabIds = { next: 1 };
  const allocateId = () => tabIds.next++;
  const privateTabIds = { next: PRIVATE_TAB_IDS };
  const allocatePrivateId = () => privateTabIds.next++;
  let nextWindowId = 1;
  let nextPrivateWindowId = PRIVATE_WINDOW_IDS;
  let internalOpener = () => {}; // data-host.js: a browser page asked for in a private window opens in a normal one
  // Whether the bookmarks bar is shown: one choice for every window of the profile (item 1.5 saves it in the settings file through onBookmarksBarChange).
  let bookmarksBar = false;
  let bookmarksBarListener = () => {};
  const insetNow = () => TOP_INSET + (bookmarksBar ? BOOKMARKS_BAR_HEIGHT : 0);
  const closedTabs = new ClosedTabStack();
  // The extension host (item E.1) hears about every tab's web contents through this; null while extension support is off.
  let tabObserver = null;
  let pageMenu = null; // context-menu.js: (tabId, contents, params) of a right click in a tab's page
  let held = () => false; // bridge-host.js: (tabId, contents) of a tab an agent session has
  let background = null; // the shell of the agent sessions' tabs
  // bridge-host.js: covered(tabId, contents) says that a session works in this tab now (the person did not take it over); opened(from, to)
  // says that a page of such a tab opened another one, which belongs to the same session.
  let sessionPages = { covered: () => false, opened: () => {} };
  let closedListener = () => {}; // menu.js rebuilds the History menu when the closed-tab stack changes
  const tabListeners = new Set(); // item 2.5: the gate hears about tabs that close, move or come to the front
  const shellTabListeners = new Set(); // bubbles.js: the tab events of every window, also a private one
  const observer = { added: (contents, win) => { if (tabObserver) tabObserver.added(contents, win); }, activated: contents => { if (tabObserver) tabObserver.activated(contents); } };

  const store = new SessionStore({ fs, file: path.join(userDataDir, SESSION_FILE) });
  const everyShell = () => [...shells.values()].filter(shell => !shell.win.isDestroyed()).sort((a, b) => a.id - b.id);
  const orderedShells = () => everyShell().filter(shell => !shell.private);
  const backgroundShells = () => (background && !background.win.isDestroyed() ? [background] : []);
  const focusedShell = () => {
    const focused = BrowserWindow.getFocusedWindow();
    return everyShell().find(shell => shell.win === focused) || null;
  };
  // The browser window in front, of either kind: the focused one, else (a window that is not the browser's has the focus, such as an
  // extension's popup) the one focused last, else the newest.
  let lastFocused = null;
  let lastNormal = null;
  const alive = shell => (shell && !shell.win.isDestroyed() ? shell : null);
  const anyFront = () => focusedShell() || alive(lastFocused) || everyShell().pop() || null;
  // The normal window last in front: where everything goes that opens a tab for someone else.
  const normalFront = () => {
    const focused = focusedShell();
    return (focused && !focused.private ? focused : null) || alive(lastNormal) || orderedShells().pop() || null;
  };
  const shellById = id => everyShell().find(shell => shell.id === id) || null;
  // Brings a normal window before a private one that is in front.
  const raise = shell => { if (!headless && shell && !shell.win.isDestroyed() && anyFront()?.private) { shell.win.show(); shell.win.focus(); } };

  // The session file: written a moment after the last change (windows, tabs, active tab, addresses, titles, window positions).
  const saver = createSaver({
    store,
    delayMs: saveDelayMs,
    collect: () => {
      const list = orderedShells();
      const focused = focusedShell();
      const front = focused?.private ? normalFront() : focused;
      return buildSnapshot({
        windows: list.map(shell => ({ bounds: shell.win.getNormalBounds(), ...shell.tabs.sessionState() })).filter(entry => entry.tabs.length),
        focusedIndex: front ? list.indexOf(front) : list.length - 1,
      });
    },
  });
  const CHANGES = new Set([EVENTS.created, EVENTS.closed, EVENTS.activated, EVENTS.url, EVENTS.title, EVENTS.moved]);

  // A new window with no place of its own opens a little below and to the right of the one in front, so it does not hide it completely.
  function cascadeFromFront() {
    const front = focusedShell() || everyShell().pop();
    if (!front) return {};
    const { x, y } = front.win.getBounds();
    const area = screen.getDisplayMatching(front.win.getBounds()).workArea;
    const nextX = x + CASCADE;
    const nextY = y + CASCADE;
    return nextX + 200 < area.x + area.width && nextY + 200 < area.y + area.height ? { x: nextX, y: nextY } : {};
  }

  // openWindow({ startUrl, restore, adopt, bounds, point })
  //   startUrl  the page of its first tab ('' = a blank tab); with `restore` it is one more tab after the restored ones
  //   restore   { tabs: [{ url, title }], activeIndex }: tabs of a saved session or a reopened tab (their pages load when first shown)
  //   adopt     { tab, view, pending }: a tab released by another window's tabs.release(): this window shows it as its only tab
  //   bounds    a saved position and size ({ x, y, width, height }), used only when it still lies on a display
  //   point     { x, y }: the screen point where the window's top left goes (a tab dragged out there)
  //   extensionPage  the start page is an extension's own page (the extension host only)
  //   private     a private window: its tabs use the private session, and nothing of it is kept (never with `restore` of the session file)
  // The returned shell has `ready`, resolved once the window's first tabs exist (or the window closed before that).
  function openWindow({ startUrl = '', restore = null, adopt = null, bounds = null, point = null, inactive = false, extensionPage = false, private: isPrivate = false } = {}) {
    if (isPrivate && !privateSession) return null;
    const tabSession = isPrivate ? privateSession.acquire() : session;
    const windowId = isPrivate ? nextPrivateWindowId++ : nextWindowId++;
    const placed = boundsOnScreen(bounds, screen.getAllDisplays().map(display => display.workArea));
    let place = WINDOW_SIZE;
    if (placed) place = placed;
    else if (point) place = { ...WINDOW_SIZE, x: point.x, y: point.y };
    else place = { ...WINDOW_SIZE, ...cascadeFromFront() };
    const win = new BrowserWindow({
      ...place,
      minWidth: 480,
      minHeight: 320,
      show: !headless && !inactive,
      title: 'T-Agent Browser',
      ...titleBarOptions(process.platform),
      backgroundColor: isPrivate ? PRIVATE_BACKGROUND : BACKGROUND,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
      },
    });
    const uiId = win.webContents.id;
    if (isPrivate) privateSession.mark(win.webContents); // nothing of this window's own page is recorded either

    const emit = (name, payload) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(EVENT_CHANNEL, { name, payload });
      for (const listener of shellTabListeners) listener(shell, name, payload);
      if (isPrivate) return; // the session file and the listeners (the gate, the bridge) never hear of a private tab
      if (CHANGES.has(name)) saver.schedule();
      for (const listener of tabListeners) listener(name, payload);
    };
    const tabs = createTabs({
      win,
      session: tabSession,
      topInset: insetNow(),
      emit,
      allocateId: isPrivate ? allocatePrivateId : allocateId,
      windowId,
      onTabClosed: isPrivate ? null : entry => { closedTabs.push(entry); closedListener(); },
      observer: isPrivate ? null : observer,
      pageMenu: (id, contents, params) => { if (pageMenu) pageMenu(id, contents, params); },
      searchUrl,
      held: isPrivate ? null : (id, contents) => held(id, contents),
      onNewWindow: url => { openWindow({ startUrl: url, private: isPrivate }); },
      route: isPrivate ? null : (openerId, contents, details, decision) => routeOpen(shell, openerId, contents, details, decision),
      onKey: () => { shell.lastKeyAt = Date.now(); },
      onEmpty: () => { if (!win.isDestroyed()) win.close(); },
      // A private window: its icons are fetched with its own session, and the browser's own pages open in a normal window.
      iconData: isPrivate ? iconData || (() => Promise.resolve(null)) : null,
      elsewhere: isPrivate ? url => internalOpener(url) : null,
    });
    let tabsReady;
    const shell = { id: windowId, win, tabs, private: isPrivate, ready: new Promise(resolve => { tabsReady = resolve; }) };
    win.on('focus', () => { lastFocused = shell; if (!isPrivate) lastNormal = shell; });
    // A window that is to stay behind: shown without the focus.
    if (inactive && !headless) win.showInactive();
    shells.set(uiId, shell);

    // The UI page is our own file and never leaves it, and it never opens windows.
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('before-input-event', (_event, input) => { if (input.type === 'keyDown') shell.lastKeyAt = Date.now(); });
    win.on('resize', () => { tabs.layout(); if (!isPrivate) saver.schedule(); });
    win.on('move', () => { if (!isPrivate) saver.schedule(); });
    // Full screen hides the traffic lights: the strip is told to give up, or take back, their room.
    const tellWindowButtons = fullScreen => {
      if (!win.webContents.isDestroyed()) win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.windowButtons, payload: { visible: windowButtonsInStrip(process.platform, fullScreen) } });
    };
    win.on('enter-full-screen', () => tellWindowButtons(true));
    win.on('leave-full-screen', () => tellWindowButtons(false));
    // The tabs of a window that is closed go on the closed-tab stack.
    // (A close held back to ask about unsaved changes, site-host.js, is not a close yet.)
    win.on('close', event => { if (event.defaultPrevented || isPrivate) return; for (const entry of tabs.closedEntries()) closedTabs.push(entry); closedListener(); });
    win.on('closed', () => {
      shells.delete(uiId);
      tabs.destroy();
      if (isPrivate) privateSession.release(); else saver.schedule();
      tabsReady();
      for (const listener of shellTabListeners) listener(shell, 'gone', {}); // its tabs went without events of their own
    });
    const firstTabs = () => {
      if (win.isDestroyed()) return;
      if (adopt) {
        tabs.adopt(adopt, { activate: true });
      } else if (restore && restore.tabs.length) {
        // The active tab first (so no other tab takes over by being first), then the others at their places; only the active page loads.
        const open = (tab, index, active) => tabs.create(tab.url, { title: tab.title, index, lazy: !active, activate: active, restored: true, pinned: tab.pinned === true, local: isFileUrl(tab.url) });
        open(restore.tabs[restore.activeIndex], restore.activeIndex, true);
        restore.tabs.forEach((tab, index) => { if (index !== restore.activeIndex) open(tab, index, false); });
        if (startUrl) tabs.create(startUrl);
      } else {
        tabs.create(startUrl, { extensionPage });
        if (isPrivate && !tabs.count()) tabs.create(''); // the address was a browser page, which opens in a normal window
      }
      tabsReady();
    };
    // A private window loads nothing until a clean-up of the private session that is under way is over.
    win.webContents.once('did-finish-load', isPrivate ? () => { void privateSession.ready().then(firstTabs); } : firstTabs);
    win.loadFile(UI_PAGE);
    if (!isPrivate) saver.schedule();
    return shell;
  }

  // The one window of the agent sessions' tabs: made when first needed, never shown, never focused, with no page of its own. Its tabs tell the
  // gate and the bridge what every tab tells, and nothing is saved of them.
  function backgroundShell() {
    if (background && !background.win.isDestroyed()) return background;
    const windowId = nextWindowId++;
    const win = new BrowserWindow({
      ...BACKGROUND_SIZE, show: false, focusable: false, fullscreenable: false, skipTaskbar: true, hiddenInMissionControl: true,
      title: 'T-Agent Browser', backgroundColor: BACKGROUND,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
    });
    const shell = { id: windowId, win, private: false, background: true, lastKeyAt: 0, ready: Promise.resolve() };
    const tabs = createTabs({
      win,
      session,
      topInset: TOP_INSET,
      emit: (name, payload) => { for (const listener of tabListeners) listener(name, payload); },
      allocateId,
      windowId,
      searchUrl,
      background: true,
      held: (id, contents) => held(id, contents),
      route: (openerId, contents, details, decision) => routeOpen(shell, openerId, contents, details, decision),
      onEmpty: () => {},
    });
    shell.tabs = tabs;
    background = shell;
    win.on('closed', () => { tabs.destroy(); if (background === shell) background = null; });
    return shell;
  }

  // A page of a session's tab opens a tab or a window: it stays in the background, for the same session. Returns the answer of
  // setWindowOpenHandler, or null to do what the browser always does.
  function routeOpen(from, openerId, contents, details, decision) {
    if (!from.background && !sessionPages.covered(openerId, contents)) return null;
    const target = backgroundShell();
    const adopted = id => { if (id !== null) sessionPages.opened(openerId, id); };
    if (decision === 'popup') {
      // A real popup keeps its link to the page that opened it: the view takes the page Chromium made.
      return { action: 'allow', createWindow: options => { const made = target.tabs.createFromOpen(options, details.url); adopted(made.id); return made.contents; } };
    }
    const tab = target.tabs.create(details.url, { activate: false });
    adopted(tab ? tab.id : null);
    return { action: 'deny' };
  }

  // Moves a tab between two of these shells (also into and out of the background), keeping the page, its history and its state.
  function moveTab(id, to, { activate = false } = {}) {
    const from = [...orderedShells(), ...backgroundShells()].find(shell => shell.tabs.has(id));
    if (!from || !to || to.win.isDestroyed()) return false;
    if (from === to) { if (activate) to.tabs.activate(id); return true; }
    const released = from.tabs.release(id);
    if (!released) return false;
    if (to.background && tabObserver?.removed) tabObserver.removed(released.view.webContents); // extensions do not see the background
    return to.tabs.adopt(released, { activate });
  }

  // Cmd+Shift+B: shows or hides the bookmarks bar in every window; each UI is told, and the tab areas move at once.
  function setBookmarksBar(visible) {
    bookmarksBar = visible === true;
    for (const shell of everyShell()) {
      shell.tabs.setTopInset(insetNow());
      if (!shell.win.webContents.isDestroyed()) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.bookmarksBar, payload: { visible: bookmarksBar } });
    }
    return bookmarksBar;
  }
  function toggleBookmarksBar() {
    setBookmarksBar(!bookmarksBar);
    bookmarksBarListener(bookmarksBar); // item 1.5 keeps the choice in the settings file
    return bookmarksBar;
  }

  // Opens the windows of the saved session. Returns true when there was one to restore.
  // `startUrl` (the environment's start page, or a link another program opened) joins the front restored window as a new tab.
  function restoreSession({ startUrl = '' } = {}) {
    const snapshot = store.load();
    if (!snapshot) return false;
    snapshot.windows.forEach((entry, index) => {
      // A saved empty tab comes back as a New Tab page (tabs.js loads it for no address).
      entry.tabs = entry.tabs.map(tab => (tab.url === 'about:blank' ? { ...tab, url: '' } : tab));
      openWindow({ restore: entry, bounds: entry.bounds, startUrl: index === snapshot.focusedIndex ? startUrl : '' });
    });
    return true;
  }

  // Cmd+Shift+T: the newest closed tab comes back in its old window at its old place when that window is still open, else in the window
  // in front (at the end), else in a new window. Returns the new tab's snapshot, or null when nothing was closed.
  // `back` picks an older entry (0 = the newest), for the History menu's list of closed tabs.
  function reopenClosed(back = 0) {
    const [entry] = back > 0 && back < closedTabs.entries.length ? closedTabs.entries.splice(closedTabs.entries.length - 1 - back, 1) : [closedTabs.pop()];
    if (!entry) return null;
    closedListener();
    // Always into a normal window, also when a private one is in front.
    const open = orderedShells();
    const front = normalFront();
    const target = resolveReopen(entry, { windowIds: open.map(shell => shell.id), focusedId: front ? front.id : null });
    if (target.windowId === null) {
      openWindow({ restore: { tabs: [{ url: entry.url, title: entry.title, pinned: entry.pinned }], activeIndex: 0 } });
      return { url: entry.url, title: entry.title };
    }
    const shell = shellById(target.windowId);
    raise(shell);
    return shell.tabs.create(entry.url, { index: target.index, activate: true, pinned: entry.pinned === true, local: isFileUrl(entry.url) });
  }

  // The same, for the entry with this key (tab search): null when it is not there any more.
  function reopenClosedKey(key) {
    const at = closedTabs.entries.findIndex(entry => entry.key === key);
    return at < 0 ? null : reopenClosed(closedTabs.entries.length - 1 - at);
  }

  // A window the person asked to go to comes to the front.
  function focusShell(shell) {
    if (headless || !shell || shell.win.isDestroyed()) return;
    if (shell.win.isMinimized()) shell.win.restore();
    shell.win.show();
    shell.win.focus();
  }

  // Moves a tab of `from` into another open window.
  function moveToWindow(from, id, windowId, index) {
    const target = shellById(windowId);
    if (!target || target === from || target.private !== from.private || !from.tabs.has(id)) return false; // tabs do not cross
    const released = from.tabs.release(id);
    if (!released) return false;
    return target.tabs.adopt(released, { index: Number.isInteger(index) ? index : null, activate: true });
  }

  // Moves a tab into a new window; returns the new window's id. A window's only tab stays (there would be nothing left behind).
  function detach(from, id, point) {
    if (!from.tabs.has(id) || from.tabs.count() < 2) return null;
    const released = from.tabs.release(id);
    if (!released) return null;
    return openWindow({ adopt: released, point, private: from.private }).id;
  }

  // A request counts only when it comes from the main frame of one of our UI windows (never from a tab, never from a subframe).
  function everyShellOf(event) {
    const shell = shells.get(event.sender.id);
    return shell && event.senderFrame === event.sender.mainFrame ? shell : null;
  }
  const shellOf = event => { const shell = everyShellOf(event); return shell && !shell.private ? shell : null; };

  // For the extension host (extensions.js, item E.1): everything chrome.tabs and chrome.windows need goes through the same tabs and windows as the
  // person's own actions, so the tab list, the session file and the closed-tab stack stay right.
  const shellOfWindow = win => orderedShells().find(shell => shell.win === win) || null;
  const shellOfContents = contents => orderedShells().find(shell => shell.tabs.tabOf(contents)) || null;
  const extensionApi = {
    setTabObserver(next) { tabObserver = next; },
    // chrome.tabs.create: a tab in the window with this BrowserWindow id (or the window in front). Resolves to { contents, win } or null.
    createTab({ windowId, url, active = true, index = null }) {
      const shell = orderedShells().find(item => item.win.id === windowId) || normalFront();
      if (!shell) return null;
      const tab = shell.tabs.create(url || '', { activate: active, index: Number.isInteger(index) && index >= 0 ? index : null, extensionPage: true });
      const contents = tab && shell.tabs.contentsFor(tab.id);
      return contents ? { contents, win: shell.win } : null;
    },
    activateTab(contents) { const shell = shellOfContents(contents); const tab = shell && shell.tabs.tabOf(contents); return Boolean(tab) && shell.tabs.activate(tab.id); },
    closeTab(contents) { const shell = shellOfContents(contents); const tab = shell && shell.tabs.tabOf(contents); return Boolean(tab) && shell.tabs.close(tab.id); },
    // chrome.windows.create: a new window whose first tab is `url`. Returns the BrowserWindow.
    createWindow({ url = '' } = {}) { return openWindow({ startUrl: url }).win; },
    // The same for a page of the calling extension; resolves once that tab exists, with its web contents (null when the window closed first).
    async createExtensionPageWindow(url) {
      const shell = openWindow({ startUrl: url, extensionPage: true });
      await shell.ready;
      return { win: shell.win, contents: shell.win.isDestroyed() ? null : shell.tabs.activeContents() };
    },
    frontWindow: () => { const shell = normalFront(); return shell ? shell.win : null; },
    closeWindow(win) { if (win && !win.isDestroyed()) win.close(); },
    // What the extension API reports for a tab: its model address and title (the page of a restored tab is not loaded yet), its place and window.
    describeTab(contents) {
      const shell = shellOfContents(contents);
      return shell ? { ...shell.tabs.tabOf(contents), win: shell.win } : null;
    },
    windowOf: shellOfWindow,
  };
  function registerIpc() {
    const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
      const shell = everyShellOf(event);
      if (!shell) throw new Error('Not allowed');
      return run(shell, ...args);
    });
    // What the person types or presses in the UI: it may name a local file.
    handle(CHANNELS.create, (shell, input) => shell.tabs.create(typeof input === 'string' ? input : '', { local: true }));
    handle(CHANNELS.close, (shell, id) => isId(id) && shell.tabs.close(id, { ask: true }));
    handle(CHANNELS.activate, (shell, id) => isId(id) && shell.tabs.activate(id));
    handle(CHANNELS.navigate, (shell, id, input) => (isId(id) && typeof input === 'string' ? shell.tabs.navigate(id, input, { local: true }) : null));
    handle(CHANNELS.back, (shell, id) => isId(id) && shell.tabs.back(id));
    handle(CHANNELS.forward, (shell, id) => isId(id) && shell.tabs.forward(id));
    handle(CHANNELS.reload, (shell, id) => isId(id) && shell.tabs.reload(id));
    handle(CHANNELS.stop, (shell, id) => {
      const contents = isId(id) ? shell.tabs.contentsFor(id) : null;
      if (contents) contents.stop();
      return Boolean(contents);
    });
    handle(CHROME_CHANNELS.state, shell => ({ bookmarksBar, windowButtons: windowButtonsInStrip(process.platform, shell.win.isFullScreen()), private: shell.private }));
    handle(CHANNELS.list, shell => shell.tabs.list());
    handle(CHANNELS.move, (shell, id, index) => (isId(id) && isId(index) ? shell.tabs.move(id, index) : null));
    handle(CHANNELS.detach, (shell, id, point) => (isId(id) ? detach(shell, id, isPoint(point) ? point : null) : null));
    handle(CHANNELS.moveToWindow, (shell, id, windowId, index) => isId(id) && isId(windowId) && moveToWindow(shell, id, windowId, index));
    handle(CHANNELS.reopenClosed, () => reopenClosed());
    handle(CHANNELS.windows, own => {
      const front = focusedShell();
      // The windows of the same kind: a tab moves only among those.
      return everyShell().filter(shell => shell.private === own.private).map(shell => ({ windowId: shell.id, focused: shell === front, tabCount: shell.tabs.count() }));
    });
  }

  return {
    openWindow,
    restoreSession,
    reopenClosed,
    reopenClosedKey,
    focusShell,
    // Menus (context-menu.js, tab-menus.js): the right click of a page, "Move Tab to New Window", and the closed tabs, newest first.
    setPageMenu: listener => { pageMenu = listener; },
    setHeld: check => { held = check; },
    detachTab: (shell, id) => detach(shell, id, null),
    closedList: (limit = 10) => closedTabs.entries.slice(-limit).reverse().map(entry => ({ ...entry })),
    onClosedChange: listener => { closedListener = listener; },
    toggleBookmarksBar,
    setBookmarksBar,
    onBookmarksBarChange: listener => { bookmarksBarListener = typeof listener === 'function' ? listener : () => {}; },
    registerIpc,
    // Writes the session now (the app is about to quit) and writes nothing after that: windows that close during the quit must not
    // replace the session with an empty one.
    flushSession: () => saver.flush(),
    stopSession: () => saver.stop(),
    windowCount: () => everyShell().length,
    // Normal windows only, the safe answer: what reads these never learns of a private window.
    frontWindow: normalFront,
    shellOf,
    allShells: orderedShells,
    // With the background shell (the tabs of agent sessions): every tab a session can have (tabShells) and every tab at all (anyShells).
    tabShells: () => [...orderedShells(), ...backgroundShells()],
    anyShells: () => [...everyShell(), ...backgroundShells()],
    backgroundShell,
    moveTab,
    isTyping: shell => Date.now() - (shell.lastKeyAt || 0) < TYPING_MS,
    setSessionPages: hooks => { sessionPages = { ...sessionPages, ...hooks }; },
    // With the private windows, for what works there too: the window in front of either kind, the window of an IPC event, every window.
    frontAny: anyFront,
    everyShellOf,
    everyShell,
    raise,
    isPrivateTab: contents => everyShell().some(shell => shell.private && shell.tabs.ownsContents(contents)),
    setInternalOpener: opener => { internalOpener = opener; },
    onTabEvent: listener => { tabListeners.add(listener); },
    // (shell, name, payload) of every window's tab events, private windows too, and 'gone' for a window that closed: only for what draws in a
    // window of the same kind.
    onShellTabEvent: listener => { shellTabListeners.add(listener); },
    extensionApi,
  };
}

module.exports = { createBrowser, TOP_INSET, BOOKMARKS_BAR_HEIGHT };
