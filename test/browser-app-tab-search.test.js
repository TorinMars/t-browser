// Tab search: what the list is given (main/tab-search.js), how typing filters it (ui/model.mjs), and the bubble of kind tabSearch
// (main/bubbles.js) with fakes and no Electron: it stays through tab changes, follows the tabs of its own kind of window, and what its rows ask for.
// "Tab search" in docs/design/browser-app-bubbles.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { tabRows, closedRows, searchData } = require('../main/tab-search');
const { createBubbles, computeBounds, KINDS, MARGIN } = require('../main/bubbles');
const { BUBBLE_CHANNELS, BUBBLE_EVENT_CHANNEL, COMMAND_CHANNEL } = require('../main/ipc-surface');

const shellOf = (id, tabs, extra = {}) => ({ id, private: false, tabs: { list: () => ({ tabs, activeId: tabs[0]?.id ?? null }), has: tab => tabs.some(each => each.id === tab) }, ...extra });

test('the rows: this window first, then the others, each in the order of its strip, with only what a row needs', () => {
  const own = shellOf(2, [{ id: 5, url: 'https://b.test/', title: 'B', audible: true, agent: true, canGoBack: true, favicon: 'https://b.test/i.png' }]);
  const other = shellOf(1, [{ id: 1, url: 'https://a.test/', title: 'A', muted: true }, { id: 3, url: 'about:blank', title: '' }]);
  const rows = tabRows(own, [other, own]);
  assert.deepEqual(rows.map(row => [row.windowId, row.id]), [[2, 5], [1, 1], [1, 3]]);
  assert.deepEqual(rows[0], { id: 5, windowId: 2, title: 'B', url: 'https://b.test/', favicon: 'https://b.test/i.png', audible: true, muted: false, agent: true });
  assert.equal(tabRows({ ...own, private: true }, [])[0].agent, false, 'no agent mark in a private window');
  const closed = closedRows(Array.from({ length: 8 }, (_, n) => ({ key: n, url: `https://c${n}.test/`, title: 'C', closedAt: n, windowId: 1 })));
  assert.equal(closed.length, 5);
  assert.deepEqual(closed[0], { key: 0, title: 'C', url: 'https://c0.test/', at: 0 });
});

test('typing filters by title and address, case ignored, every word', async () => {
  const { matchTabs, hostOf, agoText, windowNumbers } = await import('../ui/model.mjs');
  const rows = [{ title: 'Invoices · Acme', url: 'https://acme.test/invoices' }, { title: 'Release notes', url: 'https://notes.test/' }, { title: '', url: 'about:blank' }];
  const titles = query => matchTabs(rows, query).map(row => row.title);
  assert.deepEqual(titles(''), ['Invoices · Acme', 'Release notes', '']);
  assert.deepEqual(titles('ACME'), ['Invoices · Acme']);
  assert.deepEqual(titles('notes.test rel'), ['Release notes']);
  assert.deepEqual(titles('new tab'), [''], 'the name the row shows');
  assert.deepEqual(titles('acme notes'), []);
  assert.deepEqual([hostOf('https://acme.test:8080/x'), hostOf('about:blank'), hostOf('nonsense')], ['acme.test:8080', '', '']);
  const at = 1_000_000_000;
  assert.deepEqual([0, 4 * 60_000, 3 * 3_600_000, 50 * 3_600_000, -5].map(ago => agoText(at - ago, at)), ['Just now', '4 min ago', '3 h ago', '2 d ago', 'Just now']);
  assert.deepEqual([...windowNumbers([{ windowId: 4 }, { windowId: 1 }, { windowId: 4 }, { windowId: 9 }], 4)], [[4, 1], [1, 2], [9, 3]]);
});

// ---- the bubble ----

let ids = 100;
function fakeContents() {
  const contents = Object.assign(new EventEmitter(), {
    id: ++ids, mainFrame: {}, sent: [], destroyed: false, focused: 0, holds: false,
    send: (...args) => contents.sent.push(args), isDestroyed: () => contents.destroyed, loadFile() {}, setWindowOpenHandler() {},
    focus: () => { contents.focused += 1; contents.holds = true; }, isFocused: () => contents.holds, close: () => { contents.destroyed = true; },
  });
  return contents;
}

function fakeShell(id, urls, { private: isPrivate = false } = {}) {
  const log = [];
  let tabs = urls.map((url, n) => ({ id: id * 10 + n, url, title: `T${id}${n}` }));
  const win = Object.assign(new EventEmitter(), { webContents: fakeContents(), isDestroyed: () => false, contentView: { getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }) } });
  const shell = {
    id, win, private: isPrivate, log,
    tabs: {
      list: () => ({ tabs, activeId: tabs[0]?.id ?? null }), has: tab => tabs.some(each => each.id === tab), activeContents: () => null,
      activate: tab => { log.push(['activate', tab]); return true; },
      close: (tab, options) => { log.push(['close', tab, options]); tabs = tabs.filter(each => each.id !== tab); return true; },
      setBubbleView: (view, options) => log.push(['bubbleView', Boolean(view), options?.keepsKeyboard]),
    },
    retitle: (tab, title) => { tabs = tabs.map(each => (each.id === tab ? { ...each, title } : each)); },
  };
  return shell;
}

function setup(shells) {
  const handlers = new Map();
  const views = [];
  class View {
    constructor() { this.webContents = fakeContents(); views.push(this); }
    setBackgroundColor() {}
    setVisible(value) { this.visible = value; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  let tabListener = () => {};
  const focusedShells = [];
  const reopened = [];
  const browser = {
    onShellTabEvent: listener => { tabListener = listener; },
    everyShellOf: event => shells.find(shell => shell.win.webContents === event.sender) || null,
    everyShell: () => shells, allShells: () => shells.filter(shell => !shell.private), frontAny: () => shells[0],
    closedList: () => [{ key: 7, url: 'https://closed.test/', title: 'Closed', closedAt: 1 }],
    focusShell: shell => focusedShells.push(shell.id),
    reopenClosedKey: key => { reopened.push(key); return { id: shells[0].tabs.list().activeId }; },
  };
  const bubbles = createBubbles({ electron: { WebContentsView: View, ipcMain: { handle: (channel, run) => handlers.set(channel, run) } }, browser, bookmarks: {}, sites: {} });
  const view = () => views[0];
  const call = (channel, contents, ...args) => Promise.resolve().then(() => handlers.get(channel)({ sender: contents, senderFrame: contents.mainFrame }, ...args));
  const own = (channel, ...args) => call(channel, view().webContents, ...args);
  const state = () => own(BUBBLE_CHANNELS.state);
  const open = async (shell = shells[0]) => {
    const answer = await call(BUBBLE_CHANNELS.open, shell.win.webContents, 'tabSearch', { x: 1160, y: 8, width: 28, height: 28 });
    const current = await state();
    if (current) await own(BUBBLE_CHANNELS.size, current.opening, 300);
    return answer;
  };
  const turn = () => new Promise(resolve => setTimeout(resolve, 5));
  return { bubbles, views, view, call, own, state, open, turn, focusedShells, reopened, tabEvent: (shell, name, payload = {}) => tabListener(shell, name, payload) };
}

test('the list hangs under the button on its right edge, holds the keyboard and stays through tab changes', async () => {
  const shells = [fakeShell(1, ['https://a.test/', 'https://b.test/'])];
  const { view, state, open, tabEvent, turn } = setup(shells);
  const bounds = computeBounds({ kind: 'tabSearch', anchor: { x: 1160, y: 8, width: 28, height: 28 }, window: { width: 1200, height: 800 }, contentHeight: 300 });
  assert.equal(bounds.width, 380 + 2 * MARGIN);
  assert.equal(bounds.x + bounds.width - MARGIN, 1188);
  assert.deepEqual([KINDS.tabSearch.ofTab, KINDS.pageInfo.ofTab, KINDS.bookmark.ofTab], [false, true, true]);
  assert.deepEqual(await open(), { open: true });
  assert.deepEqual(shells[0].log.at(-1), ['bubbleView', true, true]);
  for (const [name, payload] of [['activated', { id: 11 }], ['closed', { id: 10 }], ['url', { id: 10, url: 'https://c.test/' }]]) tabEvent(shells[0], name, payload);
  await turn();
  assert.ok(await state(), 'still open');
  // The focus a tab change takes, before it is told, goes back.
  view().webContents.holds = false;
  view().webContents.emit('blur');
  tabEvent(shells[0], 'activated', { id: 11 });
  await turn();
  assert.ok(await state());
  assert.equal(view().webContents.holds, true);
  // A focus lost with no tab change is a click elsewhere.
  view().webContents.holds = false;
  view().webContents.emit('blur');
  await turn();
  assert.equal(await state(), null);
});

test('the list follows the tabs of its own kind of window, never the other', async () => {
  const shells = [fakeShell(1, ['https://a.test/']), fakeShell(2, ['https://b.test/']), fakeShell(3, ['https://hidden.test/'], { private: true })];
  const { view, state, open, tabEvent, turn } = setup(shells);
  await open();
  assert.deepEqual((await state()).data.tabs.map(row => row.url), ['https://a.test/', 'https://b.test/']);
  const sent = () => view().webContents.sent.filter(([channel]) => channel === BUBBLE_EVENT_CHANNEL).length;
  const before = sent();
  shells[2].retitle(30, 'Secret');
  tabEvent(shells[2], 'title', { id: 30, title: 'Secret' });
  await turn();
  assert.equal(sent(), before, 'a private tab does not even refresh it');
  shells[1].retitle(20, 'Renamed');
  tabEvent(shells[1], 'title', { id: 20, title: 'Renamed' });
  tabEvent(shells[1], 'favicon', { id: 20 });
  await turn();
  assert.equal(sent(), before + 1, 'once a turn');
  assert.equal((await state()).data.tabs[1].title, 'Renamed');
  assert.doesNotMatch(JSON.stringify(view().webContents.sent), /hidden|Secret/);
});

test('a row goes to its tab, its button closes it and the list stays, a closed one is reopened; only windows of the same kind', async () => {
  const shells = [fakeShell(1, ['https://a.test/']), fakeShell(2, ['https://b.test/', 'https://c.test/']), fakeShell(3, ['https://hidden.test/'], { private: true })];
  const { call, own, state, open, focusedShells, reopened } = setup(shells);
  await open();
  assert.equal(await own(BUBBLE_CHANNELS.tabClose, 2, 21), true);
  assert.deepEqual(shells[1].log.at(-1), ['close', 21, { ask: true }]);
  assert.ok(await state());
  for (const [windowId, id] of [[3, 30], [2, 99], [9, 10]]) {
    assert.equal(await own(BUBBLE_CHANNELS.tabGo, windowId, id), false);
    assert.equal(await own(BUBBLE_CHANNELS.tabClose, windowId, id), false);
  }
  assert.deepEqual(shells[2].log, []);
  assert.equal(await own(BUBBLE_CHANNELS.tabGo, 2, 20), true);
  assert.deepEqual([focusedShells, shells[1].log.at(-1)], [[2], ['activate', 20]]);
  assert.equal(await state(), null);
  await assert.rejects(own(BUBBLE_CHANNELS.tabGo, 2, 20), /Not allowed/, 'a closed list asks for nothing');
  await assert.rejects(call(BUBBLE_CHANNELS.tabClose, shells[0].win.webContents, 2, 20), /Not allowed/);
  await open();
  assert.equal(await own(BUBBLE_CHANNELS.tabReopen, 7), true);
  assert.deepEqual(reopened, [7]);
});

test('Window > Search Tabs asks the page of the window in front to open the list at its button', () => {
  const shells = [fakeShell(1, ['https://a.test/'])];
  const { bubbles } = setup(shells);
  bubbles.menuHandlers.searchTabs();
  assert.deepEqual(shells[0].win.webContents.sent.at(-1), [COMMAND_CHANNEL, { name: 'searchTabs', payload: {} }]);
});

test('a private window\'s list is made of private windows only, without closed tabs', () => {
  const shells = [fakeShell(1, ['https://a.test/']), fakeShell(3, ['https://hidden.test/'], { private: true })];
  const data = searchData({ everyShell: () => shells, allShells: () => shells.slice(0, 1), closedList: () => assert.fail('not asked') }, shells[1], 1);
  assert.deepEqual([data.private, data.tabs.map(row => row.url), data.closed], [true, ['https://hidden.test/'], []]);
});
