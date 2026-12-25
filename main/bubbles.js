'use strict';
// The bubble layer: small boxes that lie over the page. A window's own page lies under the tabs' views, so what has to be drawn over a page is a
// transparent WebContentsView of its own (as the gate's overlay is, overlay.js), one per window, showing one bubble at a time. A bubble has a kind
// (pageInfo, bookmark) with its own data and actions; a new kind is an entry of KINDS, a branch of gather() and a screen in ui/BubblePage.jsx.
// The view is the app's own page: it is no tab, so agent sessions, the recorder and the extension host never see it.
// docs/design/browser-app-bubbles.md.
const path = require('node:path');
const { BUBBLE_CHANNELS, BUBBLE_EVENT_CHANNEL, COMMAND_CHANNEL, COMMANDS, EVENTS } = require('./ipc-surface');
const { originOf } = require('./site-permissions');
const { BAR } = require('./bookmarks');

const BUBBLE_PAGE = path.join(__dirname, '..', 'ui', 'dist', 'bubble.html');
const MARGIN = 12; // transparent room around the box, for its shadow
const GAP = 4; // between the anchor and the box
const MIN_HEIGHT = 120; // the box keeps this much even under an anchor at the bottom of a low window
const REOPEN_MS = 400; // pressing the anchor again first takes the focus from the bubble: the press must not open it again
const KINDS = Object.freeze({
  pageInfo: Object.freeze({ width: 350, align: 'left' }),
  bookmark: Object.freeze({ width: 350, align: 'right' }),
});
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
  const { width: boxWidth, align } = KINDS[kind];
  const width = Math.min(boxWidth + 2 * MARGIN, size.width);
  const top = Math.round(num(anchor.y) + num(anchor.height)) + GAP;
  const room = Math.max(MIN_HEIGHT, size.height - top - MARGIN);
  const box = contentHeight === null ? room : Math.min(Math.max(1, Math.ceil(contentHeight)), room);
  const height = Math.min(box + 2 * MARGIN, size.height);
  const left = align === 'right' ? num(anchor.x) + num(anchor.width) - boxWidth - MARGIN : num(anchor.x) - MARGIN;
  return {
    x: Math.max(0, Math.min(Math.round(left), size.width - width)),
    y: Math.max(0, Math.min(top - MARGIN, size.height - height)),
    width,
    height,
  };
}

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
function createBubbles({ electron, browser, privateSession = null, bookmarks, sites, now = Date.now }) {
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
    const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'bubble-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, transparent: true } });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const contents = view.webContents;
    if (shell.private) privateSession?.mark(contents); // nothing of it is recorded
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    entry = { shell, view, current: null, lastBlur: null, ticket: 0 };
    contents.on('did-finish-load', () => { if (entry.current) send(entry); });
    // A click anywhere else in the window takes the focus from the bubble.
    contents.on('blur', () => { if (entry.current?.shown && !contents.isFocused?.()) close(shell, 'blur'); });
    contents.loadFile(BUBBLE_PAGE);
    entries.set(shell.id, entry);
    for (const event of ['resize', 'move', 'enter-full-screen', 'leave-full-screen', 'blur']) shell.win.on(event, () => close(shell, 'window'));
    shell.win.once('closed', () => {
      close(shell, 'window');
      entries.delete(shell.id);
      if (alive(contents)) contents.close();
    });
    return entry;
  }

  const activeTabOf = shell => {
    const { tabs, activeId } = shell.tabs.list();
    return tabs.find(tab => tab.id === activeId) || null;
  };

  // What the bubble of a kind shows for the tab in front, or null when there is no such bubble for it.
  async function gather(shell, tab, kind, options) {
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
    if (!Object.hasOwn(KINDS, kind) || !anchor || typeof anchor !== 'object') return { open: false };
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
    if (!data || shell.win.isDestroyed() || activeTabOf(shell)?.id !== tab.id) return { open: false };
    entry.current = { opening: ++openings, kind, data, tabId: tab.id, url: tab.url, anchor: { x: num(anchor.x), y: num(anchor.y), width: num(anchor.width), height: num(anchor.height) }, draft: null, shown: false };
    entry.view.setVisible(false);
    entry.view.setBounds(computeBounds({ kind, anchor: entry.current.anchor, window: shell.win.contentView.getBounds() }));
    shell.tabs.setBubbleView(entry.view);
    send(entry);
    tell(shell, { kind });
    return { open: true };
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
    entry.lastBlur = reason === 'blur' ? { kind: current.kind, at: now() } : null;
    if (current.kind === 'bookmark' && APPLIES.has(reason)) apply(current);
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
    entry.view.setBounds(computeBounds({ kind: current.kind, anchor: current.anchor, window: shell.win.contentView.getBounds(), contentHeight: height }));
    if (!current.shown) {
      current.shown = true;
      entry.view.setVisible(true);
      entry.view.webContents.focus();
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

  // The tab in front changes, closes or goes to another page.
  browser.onShellTabEvent((shell, name, payload) => {
    const entry = entries.get(shell.id);
    if (!entry) return;
    // A tab change moves the focus before it is told, so the bubble may already be closed as if by a click elsewhere: that was no press of its
    // button, and the next press opens.
    if (name === EVENTS.activated || name === EVENTS.closed || name === EVENTS.url) entry.lastBlur = null;
    if (name === EVENTS.activated && entry.pending) { entry.pending = null; entry.ticket += 1; }
    const current = entry.current;
    if (!current) return;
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

  const must = (value, run) => { if (!value) throw new Error('Not allowed'); return run(value); };
  ipcMain.handle(BUBBLE_CHANNELS.open, (event, kind, anchor, options) => must(browser.everyShellOf(event), shell => open(shell, String(kind), anchor, options)));
  ipcMain.handle(BUBBLE_CHANNELS.close, (event, reason) => must(entryOfSender(event)?.shell || browser.everyShellOf(event),
    shell => close(shell, CLOSE_REASONS.has(reason) ? reason : 'button')));
  ipcMain.handle(BUBBLE_CHANNELS.state, event => must(entryOfSender(event), ({ current }) => (current ? { opening: current.opening, kind: current.kind, data: current.data, shown: current.shown } : null)));
  ipcMain.handle(BUBBLE_CHANNELS.size, (event, opening, height) => must(entryOfSender(event), ({ shell }) => size(shell, opening, height)));
  ipcMain.handle(BUBBLE_CHANNELS.draft, (event, opening, value) => must(entryOfSender(event), ({ shell }) => draft(shell, opening, value)));

  return { open, close, size, draft, bookmarkOfSender, siteOfSender };
}

module.exports = { createBubbles, computeBounds, folderList, BUBBLE_PAGE, KINDS, MARGIN, GAP, REOPEN_MS };
