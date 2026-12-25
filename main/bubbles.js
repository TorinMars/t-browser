'use strict';
// The bubble layer: small boxes that lie over the page. A window's own page lies under the tabs' views, so what has to be drawn over a page is a
// transparent WebContentsView of its own (as the gate's overlay is, overlay.js), one per window, showing one bubble at a time. A bubble has a kind
// (pageInfo, bookmark, tabSearch, suggestions) with its own data and actions; a new kind is an entry of KINDS, a branch of gather() and a screen in
// ui/BubblePage.jsx. Where the kinds differ, the difference is a property of the kind (KINDS), not a test for its name.
// The view is the app's own page: it is no tab, so agent sessions, the recorder and the extension host never see it.
// docs/design/browser-app-bubbles.md.
const path = require('node:path');
const { BUBBLE_CHANNELS, BUBBLE_EVENT_CHANNEL, COMMAND_CHANNEL, COMMANDS, EVENTS } = require('./ipc-surface');
const { originOf } = require('./site-permissions');
const { BAR } = require('./bookmarks');
const { searchData } = require('./tab-search');

const BUBBLE_PAGE = path.join(__dirname, '..', 'ui', 'dist', 'bubble.html');
const MARGIN = 12; // transparent room around the box, for its shadow
const GAP = 4; // between the anchor and the box
const MIN_HEIGHT = 120; // the box keeps this much even under an anchor at the bottom of a low window
const REOPEN_MS = 400; // pressing the anchor again first takes the focus from the bubble: the press must not open it again
const PICK_MS = 500; // a press on a suggestion takes the focus from the address field, which closes the list: the pick still counts for this long
const MAX_ROWS = 20;
const ROW_KINDS = new Set(['bookmark', 'history', 'search']);
//   width, align     the box's width (null: the anchor's), and which of its edges is on the anchor's
//   flush            the box hangs from the anchor with no gap and no room above it
//   ofTab            it is about the tab in front: another tab in front, that tab closing or going elsewhere closes it
//   holdsKeyboard    tabs that open, close or come to the front while it is open leave the keyboard in it
//   takesFocus       it gets the keyboard when it is shown
//   closeOnBlur      losing the keyboard closes it
//   closeWithWindow  the window losing the focus, being resized, moved or made full screen closes it
//   fromPage         the window's page hands over what it shows and closes it (rows()): it is not opened by open()
const kind = props => Object.freeze({ flush: false, ofTab: true, holdsKeyboard: false, takesFocus: true, closeOnBlur: true, closeWithWindow: true, fromPage: false, ...props });
const KINDS = Object.freeze({
  pageInfo: kind({ width: 350, align: 'left' }),
  bookmark: kind({ width: 350, align: 'right' }),
  tabSearch: kind({ width: 380, align: 'right', ofTab: false, holdsKeyboard: true }),
  suggestions: kind({ width: null, align: 'left', flush: true, ofTab: false, takesFocus: false, closeOnBlur: false, closeWithWindow: false, fromPage: true }),
});
// The tab events that change what the list of tabs shows ('gone' is a window that closed, window.js).
const LISTED = new Set([EVENTS.created, EVENTS.closed, EVENTS.activated, EVENTS.title, EVENTS.url, EVENTS.favicon, EVENTS.flags, EVENTS.agent, EVENTS.moved, 'gone']);
// Closed by these, an edited bookmark is saved. Escape, Remove and Done are not here: the first drops the edit, the page does the others itself.
const APPLIES = new Set(['blur', 'window', 'tab', 'anchor', 'replaced', 'outside']);
// Closed by these, the keyboard goes back to the page in front.
const RETURNS_FOCUS = new Set(['escape', 'done', 'remove', 'button']);
const CLOSE_REASONS = new Set(['escape', 'done', 'remove', 'button', 'outside', 'anchor']);

const bookmarkable = url => /^(https?|tagent-browser):\/\//i.test(String(url || ''));
const num = value => (Number.isFinite(value) ? value : 0);

// Where the view of a bubble goes, in window coordinates: the box hangs under the anchor, its left edge (align 'left') or right edge on the
// anchor's, and the view is MARGIN larger on every side; both stay inside the window. Without a content height (before the first size report)
// the box gets all the room below the anchor.
function computeBounds({ kind, anchor, window: size, contentHeight = null }) {
  const { width: ownWidth, align, flush } = KINDS[kind];
  const boxWidth = ownWidth ?? Math.round(num(anchor.width));
  const above = flush ? 0 : MARGIN; // the transparent room above the box
  const width = Math.min(boxWidth + 2 * MARGIN, size.width);
  const top = Math.round(num(anchor.y) + num(anchor.height)) + (flush ? 0 : GAP);
  const room = Math.max(MIN_HEIGHT, size.height - top - MARGIN);
  const box = contentHeight === null ? room : Math.min(Math.max(1, Math.ceil(contentHeight)), room);
  const height = Math.min(box + above + MARGIN, size.height);
  const left = align === 'right' ? num(anchor.x) + num(anchor.width) - boxWidth - MARGIN : num(anchor.x) - MARGIN;
  return {
    x: Math.max(0, Math.min(Math.round(left), size.width - width)),
    y: Math.max(0, Math.min(top - above, size.height - height)),
    width,
    height,
  };
}

// The rows of the address field's list as the bubble gets them.
const cleanRows = rows => (Array.isArray(rows) ? rows : []).slice(0, MAX_ROWS)
  .filter(row => row && ROW_KINDS.has(row.kind) && typeof row.url === 'string' && row.url)
  .map(row => ({ kind: row.kind, title: typeof row.title === 'string' ? row.title.slice(0, 512) : '', url: row.url.slice(0, 8192) }));

// Every folder of the bookmarks tree, the two top ones included, in the tree's order with its depth.
function folderList(tree) {
  const out = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      out.push({ id: node.id, title: node.title, depth });
      walk(node.children || [], depth + 1);
    }
  };
  walk(tree, 0);
  return out;
}

// createBubbles({ electron, browser, privateSession, bookmarks, sites, now, log })
//   sites   { saved(origin, inPrivate) -> [{ kind, value }] }: the saved permission answers (site-host.js)
//   icons   the stored site icons (site-icons.js): read only, also for a private window
function createBubbles({ electron, browser, privateSession = null, bookmarks, sites, icons = null, now = Date.now }) {
  const iconOf = url => icons?.forUrl(url) || null;
  const withIcon = row => {
    const icon = row.kind === 'search' ? null : iconOf(row.url);
    return icon ? { ...row, icon } : row;
  };
  const { WebContentsView, ipcMain } = electron;
  const entries = new Map(); // shell id -> { shell, view, current, lastBlur, ticket }
  let openings = 0;

  const alive = contents => Boolean(contents) && !contents.isDestroyed();
  const tell = (shell, payload) => {
    if (!shell.win.isDestroyed() && alive(shell.win.webContents)) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.bubble, payload });
  };
  const send = entry => {
    if (!alive(entry.view.webContents)) return;
    const { current } = entry;
    entry.view.webContents.send(BUBBLE_EVENT_CHANNEL, current ? { opening: current.opening, kind: current.kind, data: current.data, shown: current.shown } : null);
  };

  function entryOf(shell) {
    let entry = entries.get(shell.id);
    if (entry) return entry;
    const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'bubble-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, transparent: true, focusOnNavigation: false } });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const contents = view.webContents;
    if (shell.private) privateSession?.mark(contents); // nothing of it is recorded
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    entry = { shell, view, current: null, lastBlur: null, ticket: 0, blurTimer: null, refresh: null, kept: null };
    contents.on('did-finish-load', () => { if (entry.current) send(entry); });
    // A click anywhere else in the window takes the focus from the bubble.
    contents.on('blur', () => blurred(entry));
    contents.loadFile(BUBBLE_PAGE);
    entries.set(shell.id, entry);
    for (const event of ['resize', 'move', 'enter-full-screen', 'leave-full-screen', 'blur']) {
      shell.win.on(event, () => { if (entry.current && KINDS[entry.current.kind].closeWithWindow) close(shell, 'window'); });
    }
    shell.win.once('closed', () => {
      close(shell, 'window');
      entries.delete(shell.id);
      if (alive(contents)) contents.close();
    });
    return entry;
  }

  // The view lost the keyboard. A bubble that holds it waits one turn: a tab that closes or opens moves the focus before it is told, and that is
  // no click elsewhere (the tab event of that turn takes the focus back).
  function blurred(entry) {
    const { current } = entry;
    const contents = entry.view.webContents;
    if (!current?.shown || !KINDS[current.kind].closeOnBlur || contents.isFocused?.()) return;
    if (!KINDS[current.kind].holdsKeyboard) { close(entry.shell, 'blur'); return; }
    clearTimeout(entry.blurTimer);
    entry.blurTimer = setTimeout(() => {
      entry.blurTimer = null;
      if (entry.current?.opening === current.opening && !contents.isDestroyed() && !contents.isFocused?.()) close(entry.shell, 'blur');
    }, 0);
  }

  const activeTabOf = shell => {
    const { tabs, activeId } = shell.tabs.list();
    return tabs.find(tab => tab.id === activeId) || null;
  };

  // What the bubble of a kind shows for the tab in front, or null when there is no such bubble for it.
  async function gather(shell, tab, kind, options) {
    if (kind === 'tabSearch') return searchData(browser, shell, now(), iconOf);
    if (kind === 'pageInfo') {
      const origin = originOf(tab.url);
      const contents = shell.tabs.contentsFor(tab.id);
      if (!origin || !contents) return null;
      let cookies = 0;
      try { cookies = (await contents.session.cookies.get({ url: tab.url })).length; } catch { /* a number only: none when it cannot be read */ }
      return {
        host: new URL(tab.url).host,
        origin,
        connection: tab.certificateError ? 'certificate' : tab.url.startsWith('http:') ? 'insecure' : 'secure',
        warningPage: Boolean(tab.certificateError && contents.taErrorPage), // the warning is shown: nobody chose to go on
        permissions: sites.saved(origin, shell.private),
        cookies,
        private: shell.private,
      };
    }
    if (!bookmarkable(tab.url)) return null;
    let record = bookmarks.findByUrl(tab.url);
    let added = options.added === true;
    if (!record) {
      record = bookmarks.add({ title: tab.title, url: tab.url, parentId: BAR });
      added = true;
    }
    if (!record) return null;
    return { id: record.id, title: record.title, parentId: record.parentId, added, folders: folderList(bookmarks.tree()), private: shell.private };
  }

  async function open(shell, kind, anchor, options = {}) {
    if (!Object.hasOwn(KINDS, kind) || KINDS[kind].fromPage || !anchor || typeof anchor !== 'object') return { open: false };
    const entry = entryOf(shell);
    const open = entry.current?.kind || entry.pending;
    if (open === kind) { entry.ticket += 1; entry.pending = null; close(shell, 'anchor'); return { open: false }; }
    close(shell, 'replaced');
    if (entry.lastBlur?.kind === kind && now() - entry.lastBlur.at < REOPEN_MS) { entry.lastBlur = null; return { open: false }; }
    const tab = activeTabOf(shell);
    if (!tab) return { open: false };
    const ticket = ++entry.ticket;
    entry.pending = kind;
    const data = await gather(shell, tab, kind, options || {});
    // Another request, or another tab in front, while the data was read.
    if (ticket !== entry.ticket) return { open: false };
    entry.pending = null;
    if (!data || shell.win.isDestroyed() || (KINDS[kind].ofTab && activeTabOf(shell)?.id !== tab.id)) return { open: false };
    show(entry, { kind, data, tabId: tab.id, url: tab.url, anchor });
    return { open: true };
  }

  const boxOf = anchor => ({ x: num(anchor.x), y: num(anchor.y), width: num(anchor.width), height: num(anchor.height) });

  // A new opening: the view goes above the page, invisible until the page of the view has said how high the box is.
  function show(entry, { kind, data, tabId, url, anchor }) {
    const { shell } = entry;
    entry.current = { opening: ++openings, kind, data, tabId, url, anchor: boxOf(anchor), draft: null, shown: false };
    entry.view.setVisible(false);
    entry.view.setBounds(computeBounds({ kind, anchor: entry.current.anchor, window: shell.win.contentView.getBounds() }));
    shell.tabs.setBubbleView(entry.view, { keepsKeyboard: KINDS[kind].holdsKeyboard });
    send(entry);
    tell(shell, { kind });
  }

  // ---- The suggestions of the address field ----
  // The window's page says what its list holds whenever that changes, and null when the list closes. A bubble that has the keyboard stays: its
  // opening took the keyboard from the field, and rows that are late must not replace it.
  function rows(shell, anchor, list, highlight) {
    const cleaned = cleanRows(list);
    if (!cleaned.length || !anchor || typeof anchor !== 'object') {
      if (entries.get(shell.id)?.current?.kind === 'suggestions') close(shell, 'field');
      return false;
    }
    const tab = activeTabOf(shell);
    if (!tab || shell.win.isDestroyed()) return false;
    const entry = entryOf(shell);
    if (entry.current && entry.current.kind !== 'suggestions') {
      if (KINDS[entry.current.kind].takesFocus) return false;
      close(shell, 'replaced');
    }
    entry.ticket += 1; // a bubble whose data is being read does not come on top of the list
    entry.pending = null;
    const data = { rows: cleaned.map(withIcon), highlight: Number.isInteger(highlight) && highlight >= 0 && highlight < cleaned.length ? highlight : -1, private: shell.private };
    const { current } = entry;
    if (!current) { show(entry, { kind: 'suggestions', data, tabId: tab.id, url: tab.url, anchor }); return true; }
    Object.assign(current, { data, tabId: tab.id, url: tab.url, anchor: boxOf(anchor) });
    entry.view.setBounds(computeBounds({ kind: 'suggestions', anchor: current.anchor, window: shell.win.contentView.getBounds(), contentHeight: current.height ?? null }));
    send(entry);
    return true;
  }

  // A press on a row. Only an address of the rows shown last is taken, also shortly after the list closed, and it loads in the tab that was in
  // front when they were shown.
  function pick(entry, url) {
    const { shell, current, kept } = entry;
    const list = current?.kind === 'suggestions' ? { rows: current.data.rows, tabId: current.tabId }
      : kept && now() - kept.at < PICK_MS ? kept : null;
    if (!list || !list.rows.some(row => row.url === url) || !shell.tabs.has(list.tabId)) return false;
    if (current?.kind === 'suggestions') close(shell, 'picked');
    entry.kept = null;
    shell.tabs.navigate(list.tabId, url, { local: true }); // as Return in the field does
    if (alive(shell.win.webContents)) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.addressDone, payload: {} });
    const page = shell.tabs.list().activeId === list.tabId ? shell.tabs.contentsFor(list.tabId) : null;
    if (alive(page)) page.focus();
    return true;
  }

  // The pointer is over a row: the field's page moves its highlight there, so the arrow keys go on from it.
  function hover(entry, index) {
    const { shell, current } = entry;
    if (current?.kind !== 'suggestions' || !Number.isInteger(index) || index < 0 || index >= current.data.rows.length) return false;
    if (alive(shell.win.webContents)) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.suggestionHover, payload: { index } });
    return true;
  }

  // An edit that was left in the bookmark bubble.
  function apply({ data, draft }) {
    const record = draft && bookmarks.get(data.id);
    if (!record) return;
    if (typeof draft.title === 'string' && draft.title !== record.title) bookmarks.update(record.id, { title: draft.title });
    if (draft.parentId && draft.parentId !== record.parentId) bookmarks.move(record.id, { parentId: draft.parentId });
  }

  function close(shell, reason) {
    const entry = entries.get(shell.id);
    const current = entry?.current;
    if (!current) return false;
    entry.current = null; // first: removing the view may report a blur
    clearTimeout(entry.blurTimer);
    entry.blurTimer = null;
    entry.lastBlur = reason === 'blur' ? { kind: current.kind, at: now() } : null;
    if (current.kind === 'bookmark' && APPLIES.has(reason)) apply(current);
    if (current.kind === 'suggestions') entry.kept = { rows: current.data.rows, tabId: current.tabId, at: now() };
    if (!shell.win.isDestroyed()) {
      entry.view.setVisible(false);
      shell.tabs.setBubbleView(null);
      send(entry);
      tell(shell, { kind: null });
      if (RETURNS_FOCUS.has(reason)) {
        const page = shell.tabs.activeContents();
        const blank = !activeTabOf(shell)?.url || activeTabOf(shell).url === 'about:blank';
        if (alive(page) && !blank) page.focus(); else if (alive(shell.win.webContents)) shell.win.webContents.focus();
      }
    }
    return true;
  }

  // The first report of an opening shows the view, in its final size.
  function size(shell, opening, height) {
    const entry = entries.get(shell.id);
    const current = entry?.current;
    if (!current || current.opening !== opening || !Number.isFinite(height) || height <= 0 || shell.win.isDestroyed()) return false;
    current.height = height;
    entry.view.setBounds(computeBounds({ kind: current.kind, anchor: current.anchor, window: shell.win.contentView.getBounds(), contentHeight: height }));
    if (!current.shown) {
      current.shown = true;
      entry.view.setVisible(true);
      if (KINDS[current.kind].takesFocus) entry.view.webContents.focus();
      send(entry);
    }
    return true;
  }

  function draft(shell, opening, value) {
    const current = entries.get(shell.id)?.current;
    if (!current || current.kind !== 'bookmark' || current.opening !== opening || !value || typeof value !== 'object') return false;
    current.draft = {
      title: typeof value.title === 'string' ? value.title.slice(0, 512) : undefined,
      parentId: typeof value.parentId === 'string' ? value.parentId.slice(0, 80) : undefined,
    };
    return true;
  }

  // The list of tabs follows the tabs of every window of its kind: a normal window never hears of a private one. Asked for once a turn.
  function refreshLists(shell) {
    for (const entry of entries.values()) {
      if (entry.current?.kind !== 'tabSearch' || entry.shell.private !== shell.private || entry.refresh) continue;
      entry.refresh = setImmediate(() => {
        entry.refresh = null;
        if (entry.current?.kind !== 'tabSearch' || entry.shell.win.isDestroyed()) return;
        entry.current.data = searchData(browser, entry.shell, now(), iconOf);
        send(entry);
      });
    }
  }

  // The tab in front changes, closes or goes to another page.
  browser.onShellTabEvent((shell, name, payload) => {
    if (LISTED.has(name)) refreshLists(shell);
    const entry = entries.get(shell.id);
    if (!entry) return;
    // A tab change moves the focus before it is told, so the bubble may already be closed as if by a click elsewhere: that was no press of its
    // button, and the next press opens.
    if (name === EVENTS.activated || name === EVENTS.closed || name === EVENTS.url) entry.lastBlur = null;
    if (name === EVENTS.activated && entry.pending) { entry.pending = null; entry.ticket += 1; }
    const current = entry.current;
    if (!current) return;
    // The focus this change took from a bubble that holds the keyboard goes back.
    if (entry.blurTimer && (name === EVENTS.activated || name === EVENTS.closed || name === EVENTS.created)) {
      clearTimeout(entry.blurTimer);
      entry.blurTimer = null;
      if (alive(entry.view.webContents)) entry.view.webContents.focus();
    }
    if (!KINDS[current.kind].ofTab) return;
    if ((name === EVENTS.activated && payload.id !== current.tabId)
      || (name === EVENTS.closed && payload.id === current.tabId)
      || (name === EVENTS.url && payload.id === current.tabId && payload.url !== current.url)) close(shell, 'tab');
  });

  // The entry of the window whose bubble view sent this, from its main frame; null for anything else.
  function entryOfSender(event) {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
    return [...entries.values()].find(entry => entry.view.webContents === event.sender && !entry.shell.win.isDestroyed()) || null;
  }
  // For the handlers of other modules that a bubble may call: what the bubble of this sender is about, or null.
  const bookmarkOfSender = event => {
    const current = entryOfSender(event)?.current;
    return current?.kind === 'bookmark' ? current.data.id : null;
  };
  function siteOfSender(event) {
    const entry = entryOfSender(event);
    if (entry?.current?.kind !== 'pageInfo') return null;
    return { origin: entry.current.data.origin, private: entry.shell.private, close: () => close(entry.shell, 'button') };
  }

  // ---- What the list of tabs asks for. Only the windows of its own kind are within reach. ----
  const listOfSender = event => {
    const entry = entryOfSender(event);
    return entry?.current?.kind === 'tabSearch' ? entry : null;
  };
  const peersOf = shell => (shell.private ? browser.everyShell().filter(each => each.private) : browser.allShells());
  const targetOf = (entry, windowId, id) => {
    const target = peersOf(entry.shell).find(each => each.id === windowId);
    return target && target.tabs.has(id) ? target : null;
  };
  function goToTab(entry, windowId, id) {
    const target = targetOf(entry, windowId, id);
    if (!target) return false;
    close(entry.shell, 'picked'); // first: the tab takes the keyboard when it comes to the front
    browser.focusShell(target);
    return target.tabs.activate(id);
  }
  function closeTab(entry, windowId, id) {
    const target = targetOf(entry, windowId, id);
    return target ? target.tabs.close(id, { ask: true }) !== false : false;
  }
  function reopen(entry, key) {
    if (entry.shell.private) return false;
    close(entry.shell, 'picked');
    const tab = browser.reopenClosedKey(key);
    if (!tab) return false;
    const target = browser.allShells().find(each => tab.id !== undefined && each.tabs.has(tab.id));
    if (target) browser.focusShell(target);
    return true;
  }

  // Window > Search Tabs (Shift+Cmd+A): the window's page opens the list at its button, which it knows the place of.
  const menuHandlers = {
    searchTabs: () => {
      const shell = browser.frontAny();
      if (shell && !shell.win.isDestroyed() && alive(shell.win.webContents)) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.searchTabs, payload: {} });
    },
  };

  const must = (value, run) => { if (!value) throw new Error('Not allowed'); return run(value); };
  ipcMain.handle(BUBBLE_CHANNELS.open, (event, kind, anchor, options) => must(browser.everyShellOf(event), shell => open(shell, String(kind), anchor, options)));
  ipcMain.handle(BUBBLE_CHANNELS.close, (event, reason) => must(entryOfSender(event)?.shell || browser.everyShellOf(event),
    shell => close(shell, CLOSE_REASONS.has(reason) ? reason : 'button')));
  ipcMain.handle(BUBBLE_CHANNELS.state, event => must(entryOfSender(event), ({ current }) => (current ? { opening: current.opening, kind: current.kind, data: current.data, shown: current.shown } : null)));
  ipcMain.handle(BUBBLE_CHANNELS.size, (event, opening, height) => must(entryOfSender(event), ({ shell }) => size(shell, opening, height)));
  ipcMain.handle(BUBBLE_CHANNELS.draft, (event, opening, value) => must(entryOfSender(event), ({ shell }) => draft(shell, opening, value)));
  ipcMain.handle(BUBBLE_CHANNELS.rows, (event, anchor, list, highlight) => must(browser.everyShellOf(event), shell => rows(shell, anchor, list, highlight)));
  // The entry is enough for a pick: the list may have closed a moment before.
  ipcMain.handle(BUBBLE_CHANNELS.pick, (event, url) => must(entryOfSender(event), entry => pick(entry, url)));
  ipcMain.handle(BUBBLE_CHANNELS.hover, (event, index) => must(entryOfSender(event), entry => hover(entry, index)));
  ipcMain.handle(BUBBLE_CHANNELS.tabGo, (event, windowId, id) => must(listOfSender(event), entry => goToTab(entry, windowId, id)));
  ipcMain.handle(BUBBLE_CHANNELS.tabClose, (event, windowId, id) => must(listOfSender(event), entry => closeTab(entry, windowId, id)));
  ipcMain.handle(BUBBLE_CHANNELS.tabReopen, (event, key) => must(listOfSender(event), entry => reopen(entry, key)));

  return { open, close, size, draft, rows, bookmarkOfSender, siteOfSender, menuHandlers };
}

module.exports = { createBubbles, computeBounds, folderList, BUBBLE_PAGE, KINDS, MARGIN, GAP, REOPEN_MS, PICK_MS };
