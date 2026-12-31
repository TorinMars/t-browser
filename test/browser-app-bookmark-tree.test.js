// The tree of a bookmarks bar folder: its data (main/bookmark-tree.js) and when the bubble layer opens and closes it (main/bubbles.js), with small
// fakes of Electron and a window. "The folder tree" in docs/design/browser-app-bubbles.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createBubbles, computeBounds, TREE_DELAYS } = require('../main/bubbles');
const { cleanSource, treeData, findRow } = require('../main/bookmark-tree');
const { createBookmarkStore, BAR } = require('../main/bookmarks');
const { BUBBLE_CHANNELS, COMMAND_CHANNEL, EVENTS } = require('../main/ipc-surface');

const ANCHOR = { x: 180, y: 84, width: 60, height: 24 };
const SIZE = { width: 1200, height: 800 };
const DELAYS = { open: 20, close: 40, menu: 80 };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function store() {
  const bookmarks = createBookmarkStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ta-tree-')), fs });
  const work = bookmarks.addFolder({ title: 'Work', parentId: BAR });
  const sub = bookmarks.addFolder({ title: 'Sub', parentId: work.id });
  const a = bookmarks.add({ title: 'A', url: 'https://a.test/', parentId: work.id });
  const b = bookmarks.add({ title: 'B', url: 'https://b.test/', parentId: sub.id });
  const other = bookmarks.addFolder({ title: 'Other work', parentId: BAR });
  return { bookmarks, work, sub, a, b, other };
}

test('the tree\'s data: the folder\'s rows with counts, an icon sent once, the items of "»", and only what it shows is acted on', () => {
  const { bookmarks, work, sub, a, b, other } = store();
  const data = treeData(bookmarks.tree(), { folder: work.id }, () => 'data:icon');
  assert.equal(data.key, work.id);
  assert.deepEqual(data.folder, { id: work.id, count: 2 });
  assert.deepEqual(data.rows.map(row => [row.title, row.kind, row.count]), [['Sub', 'folder', 1], ['A', 'bookmark', undefined]]);
  assert.deepEqual([data.icons, data.rows[1].icon, data.rows[0].children[0].icon], [['data:icon'], 0, 0]);
  const more = treeData(bookmarks.tree(), { ids: [a.id, other.id, 'gone'] });
  assert.deepEqual([more.key, more.folder, more.rows.map(row => row.title)], ['more', null, ['A', 'Other work']]);
  assert.equal(treeData(bookmarks.tree(), { folder: a.id }), null);
  assert.equal(treeData(bookmarks.tree(), { ids: ['gone'] }), null);
  assert.equal(findRow(data, b.id).url, 'https://b.test/');
  assert.equal(findRow(data, work.id).kind, 'folder');
  assert.equal(findRow(data, sub.id).kind, 'folder');
  assert.equal(findRow(data, other.id), null);
  for (const bad of [null, 'x', {}, { folder: 5 }, { ids: [] }, { ids: 'a' }]) assert.equal(cleanSource(bad), null, JSON.stringify(bad));
  assert.equal(cleanSource({ ids: Array.from({ length: 900 }, (_, n) => `i${n}`) }).ids.length, 500);
});

test('folders below the depth limit show nothing', () => {
  const { bookmarks } = store();
  let parent = BAR;
  const top = bookmarks.addFolder({ title: 'level0', parentId: BAR });
  parent = top.id;
  for (let n = 1; n <= 12; n += 1) parent = bookmarks.addFolder({ title: `level${n}`, parentId: parent }).id;
  let row = { children: treeData(bookmarks.tree(), { folder: top.id }).rows };
  let depth = 0;
  while (row.children.length) { row = row.children[0]; depth += 1; }
  assert.equal(depth, 10);
});

test('the view covers the window below the button, with no gap', () => {
  assert.deepEqual(computeBounds({ kind: 'bookmarkTree', anchor: ANCHOR, window: SIZE }), { x: 0, y: 108, width: 1200, height: 692 });
  assert.deepEqual(TREE_DELAYS, { open: 150, close: 300, menu: 600 });
});

// ---- opening and closing ----

let ids = 0;
function fakeContents() {
  const contents = Object.assign(new EventEmitter(), {
    id: ++ids, mainFrame: {}, sent: [], focused: 0, has: false,
    send: (...args) => contents.sent.push(args), isDestroyed: () => false, loadFile: () => {}, setWindowOpenHandler: () => {},
    focus: () => { contents.focused += 1; contents.has = true; }, isFocused: () => contents.has, close: () => {},
  });
  return contents;
}

function setup({ isPrivate = false } = {}) {
  const handlers = new Map();
  const views = [];
  class View {
    constructor() { this.webContents = fakeContents(); this.visible = true; this.bounds = null; views.push(this); }
    setBackgroundColor() {}
    setVisible(value) { this.visible = value; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const page = fakeContents();
  const tabs = [{ id: 1, url: 'https://acme.test/', title: 'Acme' }];
  const made = [];
  const win = Object.assign(new EventEmitter(), { webContents: fakeContents(), focused: true, isDestroyed: () => false, isFocused: () => win.focused, contentView: { getBounds: () => ({ x: 0, y: 0, ...SIZE }) } });
  const shell = {
    id: ++ids, win, private: isPrivate,
    tabs: {
      list: () => ({ tabs, activeId: 1 }), contentsFor: () => page, activeContents: () => page, setBubbleView: () => {},
      navigate: (id, url) => made.push(['navigate', id, url]), create: (url, options) => made.push(['create', url, options.activate]),
    },
  };
  let tabListener = () => {};
  const browser = {
    onShellTabEvent: listener => { tabListener = listener; },
    everyShellOf: event => (event.sender === win.webContents ? shell : null),
  };
  const data = store();
  const bubbles = createBubbles({
    electron: { WebContentsView: View, ipcMain: { handle: (channel, run) => handlers.set(channel, run) } }, browser, bookmarks: data.bookmarks,
    privateSession: { mark: () => {} }, sites: { saved: () => [] }, delays: DELAYS,
  });
  const call = (channel, contents, ...args) => Promise.resolve().then(() => handlers.get(channel)({ sender: contents, senderFrame: contents.mainFrame }, ...args));
  const ui = (channel, ...args) => call(channel, win.webContents, ...args);
  const tree = (channel, ...args) => call(channel, views[0].webContents, ...args);
  const enter = (folder, how = 'hover') => ui(BUBBLE_CHANNELS.treeEnter, { folder }, ANCHOR, how);
  const leave = (plain = false) => ui(BUBBLE_CHANNELS.treeLeave, plain);
  const pointer = where => tree(BUBBLE_CHANNELS.treePointer, where);
  const state = () => tree(BUBBLE_CHANNELS.state);
  const open = async () => (views[0] ? (await state()) : null);
  // Hovered, waited out, and shown by the view's size report.
  const openTree = async (folder = data.work.id, how = 'click') => {
    await enter(folder, how);
    const now = await state();
    await tree(BUBBLE_CHANNELS.size, now.opening, 1);
    return state();
  };
  const tell = () => win.webContents.sent.filter(([channel, message]) => channel === COMMAND_CHANNEL && message.name === 'bubble').map(([, message]) => message.payload);
  return { ...data, bubbles, views, win, page, shell, made, enter, leave, pointer, state, open, openTree, ui, tree, tell, tabEvent: (name, payload) => tabListener(shell, name, payload) };
}

test('the pointer resting on a folder opens its tree without the keyboard; leaving before that, or a window not in front, does not', async () => {
  const s = setup();
  await s.enter(s.work.id);
  assert.equal(await s.open(), null, 'not at once');
  await s.leave();
  await wait(DELAYS.open + 20);
  assert.equal(await s.open(), null, 'the pointer left in time');

  s.win.focused = false;
  await s.enter(s.work.id);
  await wait(DELAYS.open + 20);
  assert.equal(await s.open(), null);

  s.win.focused = true;
  await s.enter(s.work.id);
  await wait(DELAYS.open + 20);
  const now = await s.state();
  assert.equal(now.kind, 'bookmarkTree');
  await s.tree(BUBBLE_CHANNELS.size, now.opening, 1);
  assert.equal(s.views[0].visible, true);
  assert.equal(s.views[0].webContents.focused, 0);
  assert.deepEqual(s.views[0].bounds, { x: 0, y: 108, width: 1200, height: 692 });
  assert.deepEqual(s.tell().at(-1), { kind: 'bookmarkTree', source: s.work.id });
});

test('a press opens at once and a press after a hover does not close; another button switches at once, a bookmark closes', async () => {
  const s = setup();
  const first = await s.openTree();
  await s.enter(s.work.id, 'click');
  assert.equal((await s.state()).opening, first.opening, 'still the same tree');
  await s.enter(s.other.id);
  const next = await s.state();
  assert.deepEqual([next.data.key, next.shown, s.views[0].visible], [s.other.id, true, true]);
  await s.leave(true);
  assert.equal(await s.state(), null);
});

test('it closes once the pointer is on neither the button nor a column, and the way from one to the other keeps it', async () => {
  const s = setup();
  await s.openTree();
  await s.leave();
  await s.pointer('column'); // from the button into the tree
  await wait(DELAYS.close + 30);
  assert.ok(await s.state());
  await s.pointer('gone'); // up to the button: the two pages report in either order
  await s.enter(s.work.id);
  await wait(DELAYS.close + 30);
  assert.ok(await s.state());
  await s.pointer('outside'); // beside the columns, even without a leave of the button
  await wait(DELAYS.close / 2);
  await s.pointer('outside'); // further moves do not restart the wait
  await wait(DELAYS.close / 2 + 20);
  assert.equal(await s.state(), null);
});

test('Escape in the page or the window\'s page closes it and is not passed on; the keyboard goes back only when the tree had it', async () => {
  const s = setup();
  await s.openTree();
  let prevented = false;
  s.page.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown', key: 'Escape' });
  assert.equal(prevented, true);
  assert.equal(await s.state(), null);
  assert.equal(s.page.focused, 0);
  assert.equal(s.page.listenerCount('before-input-event') + s.win.webContents.listenerCount('before-input-event'), 0);

  await s.openTree(s.work.id, 'keys');
  assert.equal(s.views[0].webContents.focused, 1);
  await s.ui(BUBBLE_CHANNELS.close, 'escape');
  assert.equal(s.page.focused, 1);
});

test('a window event, a navigation of the tab and another tab close it', async () => {
  const s = setup();
  for (const act of [() => s.win.emit('blur'), () => s.win.emit('resize'), () => s.win.emit('move'), () => s.tabEvent(EVENTS.url, { id: 1, url: 'https://acme.test/next' }), () => s.tabEvent(EVENTS.activated, { id: 2 })]) {
    await s.openTree();
    act();
    assert.equal(await s.state(), null);
  }
});

test('rows: a bookmark in the tab in front or behind, Open All, and nothing the tree does not show', async () => {
  const s = setup();
  await s.openTree();
  assert.equal(await s.tree(BUBBLE_CHANNELS.treeOpen, 'nope', false), false);
  assert.equal(await s.tree(BUBBLE_CHANNELS.treeOpenAll, s.other.id), false);
  await s.tree(BUBBLE_CHANNELS.treeOpen, s.a.id, false);
  await s.openTree();
  await s.tree(BUBBLE_CHANNELS.treeOpen, s.b.id, true);
  await s.openTree();
  await s.tree(BUBBLE_CHANNELS.treeOpenAll, s.work.id);
  assert.deepEqual(s.made, [['navigate', 1, 'https://a.test/'], ['create', 'https://b.test/', false], ['create', 'https://b.test/', false], ['create', 'https://a.test/', false]]);
  await assert.rejects(s.tree(BUBBLE_CHANNELS.treeOpen, s.a.id, false), /Not allowed/, 'closed');
  await assert.rejects(s.ui(BUBBLE_CHANNELS.treePointer, 'column'), /Not allowed/);
});

test('a change of the bookmarks refreshes it, and a folder that is gone closes it', async () => {
  const s = setup();
  const first = await s.openTree();
  s.bookmarks.remove(s.a.id);
  s.bubbles.bookmarksChanged();
  await wait(10);
  const next = await s.state();
  assert.deepEqual([next.opening, next.data.rows.map(row => row.title), next.data.left], [first.opening, ['Sub'], ANCHOR.x]);
  s.bookmarks.remove(s.work.id);
  s.bubbles.bookmarksChanged();
  await wait(10);
  assert.equal(await s.state(), null);
});

test('the right click menu of a row keeps the tree while it is open, and is placed in the window', async () => {
  const s = setup();
  await s.openTree();
  const view = s.views[0].webContents;
  const event = { sender: view, senderFrame: view.mainFrame };
  assert.equal(s.bubbles.treeMenuOfSender(event, s.other.id), null);
  assert.equal(s.bubbles.treeMenuOfSender({ sender: s.win.webContents, senderFrame: s.win.webContents.mainFrame }, s.a.id), null);
  const menu = s.bubbles.treeMenuOfSender(event, s.a.id);
  assert.deepEqual([menu.shell, menu.x, menu.y], [s.shell, 0, 108]);
  await s.pointer('gone');
  await s.leave();
  await wait(DELAYS.close + 30);
  assert.ok(await s.state(), 'the menu holds it');
  menu.release();
  await wait(DELAYS.menu + 30);
  assert.equal(await s.state(), null);
});

test('it does not open over a bubble that has the keyboard', async () => {
  const s = setup();
  await s.ui(BUBBLE_CHANNELS.open, 'bookmark', ANCHOR);
  await s.enter(s.work.id);
  await wait(DELAYS.open + 20);
  assert.equal((await s.state()).kind, 'bookmark');
});

test('a private window has the tree, marked private', async () => {
  const s = setup({ isPrivate: true });
  assert.equal((await s.openTree()).data.private, true);
});
