// The bubble layer (main/bubbles.js) with small fakes of Electron, the window manager and a window: where a bubble goes, when it opens and
// closes, who may ask, what each kind is told, and the requests of other modules a bubble may make. No Electron import.
// "Bubble layer" in docs/design/browser-app-bubbles.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createBubbles, computeBounds, folderList, BUBBLE_PAGE, KINDS, MARGIN, PICK_MS } = require('../main/bubbles');
const { createBookmarkStore, BAR, OTHER } = require('../main/bookmarks');
const { createSiteStore, createMemoryStore } = require('../main/site-permissions');
const { createSiteHost } = require('../main/site-host');
const { createDataHost } = require('../main/data-host');
const { BUBBLE_CHANNELS, BUBBLE_EVENT_CHANNEL, COMMAND_CHANNEL, SITE_CHANNELS, DATA_CHANNELS } = require('../main/ipc-surface');

const FIELD = { x: 180, y: 46, width: 800, height: 32 };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bubbles-'));
const ANCHOR = { x: 180, y: 46, width: 28, height: 28 };
const SIZE = { width: 1200, height: 800 };

// ---- where a bubble goes ----

test('the view hangs under the anchor, on its left edge for page info and its right edge for a bookmark, with room for the shadow', () => {
  const info = computeBounds({ kind: 'pageInfo', anchor: ANCHOR, window: SIZE, contentHeight: 300 });
  assert.deepEqual(info, { x: ANCHOR.x - MARGIN, y: 46 + 28 + 4 - MARGIN, width: 350 + 2 * MARGIN, height: 300 + 2 * MARGIN });
  const star = computeBounds({ kind: 'bookmark', anchor: { x: 900, y: 46, width: 28, height: 28 }, window: SIZE, contentHeight: 200.4 });
  assert.equal(star.x + star.width - MARGIN, 928);
  assert.equal(star.height, 201 + 2 * MARGIN);
});

test('the view stays inside the window, and the box gets no more than the room below the anchor', () => {
  assert.equal(computeBounds({ kind: 'bookmark', anchor: ANCHOR, window: SIZE, contentHeight: 100 }).x, 0);
  const right = computeBounds({ kind: 'pageInfo', anchor: { ...ANCHOR, x: 1180 }, window: SIZE, contentHeight: 100 });
  assert.equal(right.x + right.width, SIZE.width);
  const low = computeBounds({ kind: 'pageInfo', anchor: ANCHOR, window: { width: 1200, height: 320 }, contentHeight: 900 });
  assert.equal(low.y + low.height, 320);
  assert.equal(low.height, 320 - 78 - MARGIN + 2 * MARGIN);
  // Before the first size report: all the room there is.
  assert.equal(computeBounds({ kind: 'pageInfo', anchor: ANCHOR, window: SIZE }).height, 800 - 78 - MARGIN + 2 * MARGIN);
  const tiny = computeBounds({ kind: 'pageInfo', anchor: ANCHOR, window: { width: 200, height: 100 }, contentHeight: 900 });
  assert.deepEqual([tiny.x, tiny.y, tiny.width, tiny.height], [0, 0, 200, 100]);
});

test('every folder of the tree with its depth, the two top ones included', () => {
  const dir = tmp();
  const store = createBookmarkStore({ dir, fs });
  const work = store.addFolder({ title: 'Work', parentId: BAR });
  store.addFolder({ title: 'Invoices', parentId: work.id });
  store.add({ title: 'A', url: 'https://a.test/' });
  assert.deepEqual(folderList(store.tree()).map(folder => [folder.title, folder.depth]), [['Bookmarks bar', 0], ['Work', 1], ['Invoices', 2], ['Other bookmarks', 0]]);
});

// ---- fakes ----

let ids = 0;
function fakeContents(cookies = null) {
  const contents = Object.assign(new EventEmitter(), {
    id: ++ids, mainFrame: {}, sent: [], destroyed: false, focused: 0, loaded: '', asked: [],
    send: (...args) => contents.sent.push(args), isDestroyed: () => contents.destroyed, loadFile: file => { contents.loaded = file; },
    setWindowOpenHandler: run => { contents.openHandler = run; }, focus: () => { contents.focused += 1; }, isFocused: () => false,
    close: () => { contents.destroyed = true; },
    session: { cookies: { get: async filter => { contents.asked.push(filter); return Array.from({ length: cookies ?? 0 }, (_, n) => ({ name: `c${n}` })); } } },
  });
  return contents;
}

function fakeWindow({ private: isPrivate = false, url = 'https://acme.test/invoices', cookies = 3, certificateError = false } = {}) {
  const page = fakeContents(cookies);
  const tabs = [{ id: 1, url, title: 'Invoices', certificateError }, { id: 2, url: 'https://other.test/', title: 'Other' }];
  let activeId = 1;
  const bubbles = [];
  const win = Object.assign(new EventEmitter(), { webContents: fakeContents(), isDestroyed: () => false, contentView: { getBounds: () => ({ x: 0, y: 0, ...SIZE }) } });
  const shell = {
    id: ++ids, win, private: isPrivate, page, bubbles,
    tabs: {
      list: () => ({ tabs, activeId }),
      contentsFor: () => page,
      activeContents: () => page,
      setBubbleView: view => bubbles.push(view),
      tabOf: () => null,
      ownsContents: contents => contents === page,
    },
    tab: tabs[0],
    activate: id => { activeId = id; },
  };
  return shell;
}

function fakeElectron() {
  const handlers = new Map();
  const views = [];
  class View {
    constructor(options) { this.options = options; this.webContents = fakeContents(); this.visible = true; this.bounds = null; views.push(this); }
    setBackgroundColor(color) { this.color = color; }
    setVisible(value) { this.visible = value; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const ipcMain = { handle: (channel, run) => { assert.equal(handlers.has(channel), false, `${channel} is handled once`); handlers.set(channel, run); }, on() {} };
  return { electron: { WebContentsView: View, ipcMain }, handlers, views };
}

function setup({ shells = [fakeWindow()], clock = { value: 1000 }, saved = () => [], icons = null } = {}) {
  const { electron, handlers, views } = fakeElectron();
  const store = createBookmarkStore({ dir: tmp(), fs });
  let tabListener = () => {};
  const browser = {
    onShellTabEvent: listener => { tabListener = listener; },
    everyShellOf: event => shells.find(shell => shell.win.webContents === event.sender && event.senderFrame === event.sender.mainFrame) || null,
  };
  const marked = [];
  const asked = [];
  const bubbles = createBubbles({
    electron, browser, privateSession: { mark: contents => marked.push(contents) }, bookmarks: store, icons,
    sites: { saved: (origin, inPrivate) => { asked.push([origin, inPrivate]); return saved(origin, inPrivate); } }, now: () => clock.value,
  });
  const from = contents => ({ sender: contents, senderFrame: contents.mainFrame });
  const call = (channel, contents, ...args) => Promise.resolve().then(() => handlers.get(channel)(from(contents), ...args));
  const shell = shells[0];
  const open = (kind, options, target = shell) => call(BUBBLE_CHANNELS.open, target.win.webContents, kind, ANCHOR, options);
  const view = () => views[0];
  const state = () => call(BUBBLE_CHANNELS.state, view().webContents);
  const show = async (height = 200) => { const { opening } = await state(); await call(BUBBLE_CHANNELS.size, view().webContents, opening, height); return opening; };
  const commands = () => shell.win.webContents.sent.filter(([channel, message]) => channel === COMMAND_CHANNEL && message.name === 'bubble').map(([, message]) => message.payload.kind);
  return { bubbles, handlers, views, view, store, marked, asked, call, open, state, show, commands, shell, clock, tabEvent: (name, payload, target = shell) => tabListener(target, name, payload) };
}

// ---- opening and closing ----

test('the view is the app\'s own locked-down page, invisible until its first size report, then focused and above the page', async () => {
  const { open, view, views, state, call, commands, shell } = setup();
  assert.deepEqual(await open('pageInfo'), { open: true });
  assert.equal(view().webContents.loaded, BUBBLE_PAGE);
  const prefs = view().options.webPreferences;
  assert.deepEqual([prefs.sandbox, prefs.contextIsolation, prefs.nodeIntegration, prefs.transparent], [true, true, false, true]);
  assert.match(prefs.preload, /bubble-preload\.js$/);
  assert.deepEqual(view().webContents.openHandler(), { action: 'deny' });
  let prevented = false;
  view().webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(shell.bubbles.at(-1), view());
  assert.equal(view().visible, false);
  assert.equal(view().webContents.focused, 0);
  assert.deepEqual(commands(), ['pageInfo']);
  const { opening, shown } = await state();
  assert.equal(shown, false);
  await call(BUBBLE_CHANNELS.size, view().webContents, opening + 99, 100); // a report of an older opening
  assert.equal(view().visible, false);
  await call(BUBBLE_CHANNELS.size, view().webContents, opening, 260);
  assert.equal(view().visible, true);
  assert.equal(view().webContents.focused, 1);
  assert.equal(view().bounds.height, 260 + 2 * MARGIN);
  await call(BUBBLE_CHANNELS.size, view().webContents, opening, 300);
  assert.equal(view().webContents.focused, 1, 'a later report only sizes');
  assert.equal(view().bounds.height, 300 + 2 * MARGIN);
  assert.equal(view().webContents.sent.at(-1)[0], BUBBLE_EVENT_CHANNEL);
  await open('bookmark');
  assert.equal(views.length, 1, 'one view per window');
  assert.equal((await state()).kind, 'bookmark', 'one bubble at a time');
});

test('Escape, a lost focus, the window and the tab close it; after Escape the page has the keyboard again', async () => {
  const { open, show, view, state, call, commands, tabEvent, shell, clock } = setup();
  const reopen = async () => { clock.value += 1000; shell.activate(1); await open('pageInfo'); await show(); assert.ok(await state()); };
  await reopen();
  await call(BUBBLE_CHANNELS.close, view().webContents, 'escape');
  assert.equal(await state(), null);
  assert.equal(shell.bubbles.at(-1), null);
  assert.equal(view().visible, false);
  assert.equal(shell.page.focused, 1);
  assert.equal(commands().at(-1), null);
  await reopen();
  view().webContents.emit('blur');
  assert.equal(await state(), null);
  assert.equal(shell.page.focused, 1, 'the focus went elsewhere already');
  for (const event of ['resize', 'move', 'enter-full-screen', 'leave-full-screen', 'blur']) {
    await reopen();
    shell.win.emit(event);
    assert.equal(await state(), null, event);
  }
  for (const [name, payload] of [['activated', { id: 2 }], ['closed', { id: 1 }], ['url', { id: 1, url: 'https://acme.test/next' }]]) {
    await reopen();
    tabEvent(name, payload);
    assert.equal(await state(), null, name);
  }
  // What does not concern the tab of the bubble leaves it.
  await reopen();
  tabEvent('activated', { id: 1 });
  tabEvent('url', { id: 1, url: shell.tab.url });
  tabEvent('url', { id: 2, url: 'https://elsewhere.test/' });
  tabEvent('closed', { id: 2 });
  tabEvent('title', { id: 1, title: 'x' });
  assert.ok(await state());
  shell.win.emit('closed');
  assert.equal(view().webContents.destroyed, true);
});

test('the anchor pressed again closes it, also when the press took the focus first', async () => {
  const { open, show, view, state, clock, tabEvent } = setup();
  await open('pageInfo');
  await show();
  assert.deepEqual(await open('pageInfo'), { open: false });
  assert.equal(await state().catch(() => null), null);
  await open('pageInfo');
  await show();
  view().webContents.emit('blur');
  clock.value += 100;
  assert.deepEqual(await open('pageInfo'), { open: false }, 'the press that blurred it does not open it again');
  assert.deepEqual(await open('pageInfo'), { open: true });
  await show();
  view().webContents.emit('blur');
  clock.value += 1000;
  assert.deepEqual(await open('pageInfo'), { open: true }, 'a later press opens');
  // A tab change takes the focus first and is told afterwards: no press of the button blurred that bubble.
  await show();
  view().webContents.emit('blur');
  tabEvent('activated', { id: 1 });
  assert.deepEqual(await open('pageInfo'), { open: true });
});

test('a tab changed while the data was read opens nothing; a page without a bubble of that kind opens nothing', async () => {
  const slow = setup();
  let answer;
  slow.shell.page.session.cookies.get = () => new Promise(resolve => { answer = resolve; });
  const pending = slow.open('pageInfo');
  await new Promise(resolve => setImmediate(resolve));
  slow.shell.activate(2);
  slow.tabEvent('activated', { id: 2 });
  answer([]);
  assert.deepEqual(await pending, { open: false });
  assert.equal(slow.shell.bubbles.length, 0);
  for (const url of ['tagent-browser://settings/', 'file:///Users/me/a.html', 'view-source:https://a.test/', '', 'about:blank']) {
    const each = setup({ shells: [fakeWindow({ url })] });
    assert.deepEqual(await each.open('pageInfo'), { open: false }, url);
  }
  const none = setup({ shells: [fakeWindow({ url: 'view-source:https://a.test/' })] });
  assert.deepEqual(await none.open('bookmark'), { open: false });
  assert.equal(none.store.all().length, 0);
  assert.deepEqual(await none.open('nothing'), { open: false });
});

test('only a window of the browser opens a bubble, and only the main frame of a bubble view uses its channels', async () => {
  const { open, call, view, shell, show, handlers } = setup();
  await open('pageInfo');
  await show();
  const stranger = fakeContents();
  await assert.rejects(call(BUBBLE_CHANNELS.open, stranger, 'pageInfo', ANCHOR), /Not allowed/);
  await assert.rejects(call(BUBBLE_CHANNELS.open, view().webContents, 'pageInfo', ANCHOR), /Not allowed/);
  for (const channel of [BUBBLE_CHANNELS.state, BUBBLE_CHANNELS.size, BUBBLE_CHANNELS.draft]) {
    await assert.rejects(call(channel, stranger, 1, 1), /Not allowed/);
    await assert.rejects(call(channel, shell.win.webContents, 1, 1), /Not allowed/);
    assert.throws(() => handlers.get(channel)({ sender: view().webContents, senderFrame: {} }), /Not allowed/, 'a subframe');
  }
  await assert.rejects(call(BUBBLE_CHANNELS.close, stranger, 'escape'), /Not allowed/);
});

// ---- what each kind is told ----

test('page info: the three states of the connection, the cookies of the tab\'s own session, the saved answers of the window\'s kind', async () => {
  const cases = [[{ url: 'https://acme.test/invoices' }, 'secure'], [{ url: 'http://acme.test/login' }, 'insecure'], [{ certificateError: true }, 'certificate']];
  for (const [options, connection] of cases) {
    const each = setup({ shells: [fakeWindow(options)], saved: () => [{ kind: 'camera', value: 'allow' }] });
    await each.open('pageInfo');
    const { data } = await each.state();
    assert.equal(data.connection, connection);
    assert.equal(data.host, 'acme.test');
    assert.equal(data.cookies, 3);
    assert.deepEqual(each.shell.page.asked, [{ url: each.shell.tab.url }]);
    assert.deepEqual(data.permissions, [{ kind: 'camera', value: 'allow' }]);
    assert.deepEqual(each.asked, [[new URL(each.shell.tab.url).origin, false]]);
    assert.equal(data.private, false);
    assert.equal(data.folders, undefined, 'only its own kind');
  }
  const hidden = setup({ shells: [fakeWindow({ private: true, cookies: 1 })] });
  await hidden.open('pageInfo');
  assert.equal((await hidden.state()).data.private, true);
  assert.deepEqual(hidden.asked, [['https://acme.test', true]]);
  assert.deepEqual(hidden.marked, [hidden.view().webContents], 'nothing of a private window is recorded');
});

test('the bookmark bubble adds a page that is not bookmarked, edits one that is, and lists the folders', async () => {
  const { open, state, store, shell } = setup();
  const work = store.addFolder({ title: 'Work', parentId: BAR });
  await open('bookmark');
  let { data } = await state();
  assert.equal(data.added, true);
  assert.equal(data.title, 'Invoices');
  assert.equal(data.parentId, BAR);
  assert.equal(store.findByUrl(shell.tab.url).id, data.id);
  assert.deepEqual(data.folders.map(folder => folder.id), [BAR, work.id, OTHER]);
  assert.equal(data.cookies, undefined);
  await open('bookmark'); // closes
  await open('bookmark');
  ({ data } = await state());
  assert.equal(data.added, false);
  assert.equal(store.all().filter(record => record.kind === 'bookmark').length, 1);
  await open('bookmark');
  await open('bookmark', { added: true }); // Cmd+D added it just before
  assert.equal((await state()).data.added, true);
});

test('an edit left in the bubble is saved by a click outside, not by Escape, and nothing is written per key', async () => {
  const { open, show, view, call, store, shell, clock } = setup();
  const work = store.addFolder({ title: 'Work', parentId: BAR });
  let writes = 0;
  const update = store.update;
  store.update = (...args) => { writes += 1; return update(...args); };
  const edit = async (title, parentId = BAR) => {
    clock.value += 1000;
    await open('bookmark');
    const opening = await show();
    for (let n = 1; n <= title.length; n += 1) await call(BUBBLE_CHANNELS.draft, view().webContents, opening, { title: title.slice(0, n), parentId });
    assert.equal(writes, 0);
  };
  const title = () => store.findByUrl(shell.tab.url).title;
  await edit('Dropped');
  await call(BUBBLE_CHANNELS.close, view().webContents, 'escape');
  assert.equal(title(), 'Invoices', 'the bookmark stays, the edit does not');
  await edit('Kept');
  view().webContents.emit('blur');
  assert.equal(title(), 'Kept');
  writes = 0;
  await edit('Moved', work.id);
  await call(BUBBLE_CHANNELS.close, view().webContents, 'outside');
  assert.equal(title(), 'Moved');
  assert.equal(store.findByUrl(shell.tab.url).parentId, work.id);
});

test('what a bubble may ask of others: its own bookmark, its own site', async () => {
  const { open, show, view, bubbles } = setup();
  const event = contents => ({ sender: contents, senderFrame: contents.mainFrame });
  await open('bookmark');
  await show();
  const id = bubbles.bookmarkOfSender(event(view().webContents));
  assert.ok(id);
  assert.equal(bubbles.siteOfSender(event(view().webContents)), null);
  assert.equal(bubbles.bookmarkOfSender(event(fakeContents())), null);
  assert.equal(bubbles.bookmarkOfSender({ sender: view().webContents, senderFrame: {} }), null);
  await open('pageInfo');
  await show();
  assert.equal(bubbles.bookmarkOfSender(event(view().webContents)), null);
  assert.equal(bubbles.siteOfSender(event(view().webContents)).origin, 'https://acme.test');
});

// ---- the handlers of the other modules ----

test('the site requests of the page info bubble change its own site, in the answers of its window', async () => {
  const handlers = new Map();
  const opened = [];
  const app = new EventEmitter();
  const session = {};
  const browser = { frontWindow: () => null, frontAny: () => null, openWindow: options => { opened.push(options.startUrl); return {}; }, everyShell: () => [], allShells: () => [], everyShellOf: () => null };
  let bubble = null;
  const userData = tmp();
  const host = createSiteHost({
    electron: { app, ipcMain: { handle: (channel, run) => handlers.set(channel, run) }, webContents: { getAllWebContents: () => [] } },
    session, browser, userData, agent: { state: () => ({ held: false }) }, bubbleSite: () => bubble,
  });
  host.registerIpc();
  const event = { sender: {}, senderFrame: null };
  const set = (...args) => handlers.get(SITE_CHANNELS.set)(event, ...args);
  assert.throws(() => set('https://a.test', 'camera', 'allow'), /Not allowed/, 'no bubble, no site settings page');
  let closed = 0;
  bubble = { origin: 'https://a.test', private: false, close: () => { closed += 1; } };
  assert.deepEqual(set('https://a.test', 'camera', 'allow'), { permissions: [{ kind: 'camera', value: 'allow' }] });
  assert.equal(createSiteStore({ fs, dir: userData }).get('https://a.test', 'camera'), 'allow');
  assert.throws(() => set('https://b.test', 'camera', 'allow'), /Not allowed/, 'another site');
  assert.throws(() => handlers.get(SITE_CHANNELS.reset)(event), /Not allowed/);
  assert.deepEqual(handlers.get(SITE_CHANNELS.remove)(event, 'https://a.test'), { permissions: [] });
  handlers.get(SITE_CHANNELS.open)(event);
  assert.equal(closed, 1);
  // A private window: in memory only, never the profile's, and no Site settings.
  set('https://a.test', 'microphone', 'block');
  bubble = { ...bubble, private: true };
  assert.deepEqual(set('https://a.test', 'camera', 'allow'), { permissions: [{ kind: 'camera', value: 'allow' }] });
  assert.equal(createSiteStore({ fs, dir: userData }).get('https://a.test', 'camera'), undefined);
  assert.deepEqual(host.saved('https://a.test', true), [{ kind: 'camera', value: 'allow' }]);
  assert.deepEqual(set('https://a.test', 'camera', 'ask'), { permissions: [] });
  assert.deepEqual(host.saved('https://a.test', false), [{ kind: 'microphone', value: 'block' }]);
  assert.throws(() => handlers.get(SITE_CHANNELS.open)(event), /Not allowed/);
  const memory = createMemoryStore();
  memory.set('https://a.test', 'camera', 'allow');
  memory.remove('https://a.test');
  assert.equal(memory.get('https://a.test', 'camera'), undefined);
});

test('the bookmark channels take the bubble\'s own bookmark for update, move and remove, and nothing else from it', async () => {
  const handlers = new Map();
  const app = Object.assign(new EventEmitter(), { getPath: () => tmp(), getLocale: () => 'en' });
  const session = Object.assign(new EventEmitter(), { protocol: { handle() {}, isProtocolHandled: () => false }, registerPreloadScript() {}, fetch: async () => null });
  const browser = { everyShell: () => [], allShells: () => [], everyShellOf: () => null, shellOf: () => null, frontWindow: () => null, setBookmarksBar() {}, onBookmarksBarChange() {} };
  let mine = null;
  const data = createDataHost({
    electron: { app, ipcMain: { handle: (channel, run) => handlers.set(channel, run), on() {} }, webContents: { getAllWebContents: () => [] }, shell: {}, Notification: null },
    session, browser, userData: tmp(), settings: {}, saveSettings() {}, headless: true, bubbleBookmark: () => mine,
  });
  const record = data.stores.bookmarks.add({ title: 'A', url: 'https://a.test/' });
  const other = data.stores.bookmarks.add({ title: 'B', url: 'https://b.test/' });
  const event = { sender: { session: {}, mainFrame: {} }, senderFrame: null };
  const update = (...args) => handlers.get(DATA_CHANNELS.bookmarksUpdate)(event, ...args);
  assert.throws(() => update(record.id, { title: 'x' }), /Not allowed/);
  mine = record.id;
  assert.equal(update(record.id, { title: 'Renamed' }).title, 'Renamed');
  assert.equal(handlers.get(DATA_CHANNELS.bookmarksMove)(event, record.id, { parentId: OTHER }).parentId, OTHER);
  assert.throws(() => update(other.id, { title: 'x' }), /Not allowed/);
  for (const channel of [DATA_CHANNELS.bookmarksTree, DATA_CHANNELS.bookmarksAdd, DATA_CHANNELS.historyQuery, DATA_CHANNELS.downloadsList]) {
    assert.throws(() => handlers.get(channel)(event, record.id), /Not allowed/, channel);
  }
  assert.deepEqual(handlers.get(DATA_CHANNELS.bookmarksRemove)(event, record.id), [record.id]);
  data.flush();
  data.stop();
});

test('Bookmark This Page bookmarks the page in front and asks the window for the bubble', () => {
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (...args) => sent.push(args) } };
  const tabs = { list: () => ({ tabs: [{ id: 1, url: 'https://a.test/', title: 'A' }], activeId: 1 }) };
  const app = Object.assign(new EventEmitter(), { getPath: () => tmp(), getLocale: () => 'en' });
  const session = Object.assign(new EventEmitter(), { protocol: { handle() {}, isProtocolHandled: () => false }, registerPreloadScript() {} });
  const browser = { everyShell: () => [], allShells: () => [], everyShellOf: () => null, frontWindow: () => null, frontAny: () => ({ win, tabs }), setBookmarksBar() {}, onBookmarksBarChange() {} };
  const data = createDataHost({
    electron: { app, ipcMain: { handle() {}, on() {} }, webContents: { getAllWebContents: () => [] }, shell: {}, Notification: null },
    session, browser, userData: tmp(), settings: {}, saveSettings() {}, headless: true,
  });
  data.menuHandlers.bookmarkThisPage();
  data.menuHandlers.bookmarkThisPage();
  assert.deepEqual(sent, [[COMMAND_CHANNEL, { name: 'bookmarkBubble', payload: { added: true } }], [COMMAND_CHANNEL, { name: 'bookmarkBubble', payload: { added: false } }]]);
  assert.equal(data.stores.bookmarks.all().length, 1);
  data.flush();
  data.stop();
});

// ---- the address field's list ----

const ROWS = [{ kind: 'bookmark', title: 'Invoices', url: 'https://acme.test/invoices' }, { kind: 'search', title: 'acme', url: 'https://search.test/?q=acme' }];

function listSetup() {
  const shell = fakeWindow();
  const loaded = [];
  Object.assign(shell.tabs, { has: id => shell.tabs.list().tabs.some(tab => tab.id === id), navigate: (...args) => { loaded.push(args); return args[1]; } });
  const each = setup({ shells: [shell] });
  const send = (rows, highlight = -1, anchor = FIELD) => each.call(BUBBLE_CHANNELS.rows, shell.win.webContents, anchor, rows, highlight);
  const pick = url => each.call(BUBBLE_CHANNELS.pick, each.view().webContents, url);
  const told = name => shell.win.webContents.sent.filter(([channel, message]) => channel === COMMAND_CHANNEL && message.name === name).map(([, message]) => message.payload);
  return { ...each, shell, loaded, send, pick, told };
}

test('the list is as wide as the field and hangs from it with no gap and no room above', () => {
  const bounds = computeBounds({ kind: 'suggestions', anchor: FIELD, window: SIZE, contentHeight: 96 });
  assert.deepEqual(bounds, { x: FIELD.x - MARGIN, y: 78, width: 800 + 2 * MARGIN, height: 96 + MARGIN });
  assert.equal(computeBounds({ kind: 'suggestions', anchor: FIELD, window: SIZE }).height, 800 - 78 - MARGIN + MARGIN);
  const { takesFocus, closeOnBlur, closeWithWindow, ofTab } = KINDS.suggestions;
  assert.deepEqual([takesFocus, closeOnBlur, closeWithWindow, ofTab], [false, false, false, false]);
  assert.deepEqual([KINDS.pageInfo.takesFocus, KINDS.bookmark.closeOnBlur, KINDS.tabSearch.closeWithWindow], [true, true, true]);
});

test('the rows of the field\'s page are shown without taking the keyboard, follow its highlight, and close only on its word', async () => {
  const { send, show, view, state, call, shell, tabEvent, open } = listSetup();
  assert.equal(await send(ROWS), true);
  assert.equal((await state()).kind, 'suggestions');
  await show(96);
  assert.equal(view().visible, true);
  assert.equal(view().webContents.focused, 0, 'the person keeps typing');
  const { opening, data } = await state();
  assert.deepEqual(data, { rows: ROWS, highlight: -1, private: false });
  await send(ROWS, 1, { ...FIELD, width: 600 });
  assert.equal((await state()).opening, opening, 'the same list');
  assert.equal((await state()).data.highlight, 1);
  assert.equal(view().bounds.width, 600 + 2 * MARGIN);
  for (const event of ['resize', 'move', 'blur']) shell.win.emit(event);
  view().webContents.emit('blur');
  tabEvent('url', { id: 1, url: 'https://acme.test/next' });
  tabEvent('activated', { id: 2 });
  assert.ok(await state(), 'the field\'s page says when it closes');
  assert.equal(await send([]), false);
  assert.equal(await state(), null);
  // Unknown kinds of row and rows without an address are left out; the kind cannot be opened as a button's bubble is.
  await send([{ kind: 'other', url: 'https://x.test/' }, { kind: 'history' }, ROWS[0]]);
  assert.deepEqual((await state()).data.rows, [ROWS[0]]);
  await send(null);
  assert.deepEqual(await call(BUBBLE_CHANNELS.open, shell.win.webContents, 'suggestions', FIELD), { open: false });
  // An empty list does not close another bubble, and late rows do not replace one that has the keyboard.
  await open('pageInfo');
  await send([]);
  await send(ROWS);
  assert.equal((await state()).kind, 'pageInfo');
});

test('a press picks a row shown last, also a moment after the list closed, and loads it in the tab of the list', async () => {
  const { send, pick, view, state, call, shell, loaded, told, clock } = listSetup();
  await send(ROWS);
  assert.equal(await pick('https://elsewhere.test/'), false, 'not one of the rows');
  assert.equal(await pick(ROWS[0].url), true);
  assert.deepEqual(loaded, [[1, ROWS[0].url, { local: true }]]);
  assert.equal(await state(), null);
  assert.equal(shell.page.focused, 1, 'the page has the keyboard, as after Return');
  assert.deepEqual(told('addressDone'), [{}]);
  assert.equal(await pick(ROWS[0].url), false, 'once');

  // The press took the focus from the field, and the list closed before the pick arrived.
  await send(ROWS);
  await send([]);
  clock.value += PICK_MS - 1;
  shell.activate(2);
  assert.equal(await pick(ROWS[1].url), true);
  assert.deepEqual(loaded.at(-1), [1, ROWS[1].url, { local: true }], 'the tab that was in front when the list was shown');
  assert.equal(shell.page.focused, 1, 'it is not in front any more');
  shell.activate(1);
  await send(ROWS);
  await send([]);
  clock.value += PICK_MS;
  assert.equal(await pick(ROWS[0].url), false, 'too late');
  assert.equal(loaded.length, 2);

  await send(ROWS);
  const hover = index => call(BUBBLE_CHANNELS.hover, view().webContents, index);
  assert.equal(await hover(1), true);
  assert.equal(await hover(2), false);
  assert.deepEqual(told('suggestionHover'), [{ index: 1 }]);
  for (const channel of [BUBBLE_CHANNELS.pick, BUBBLE_CHANNELS.hover]) await assert.rejects(call(channel, shell.win.webContents, ROWS[0].url), /Not allowed/);
  await assert.rejects(call(BUBBLE_CHANNELS.rows, view().webContents, FIELD, ROWS, -1), /Not allowed/);
});

test('the address field\'s list gets the stored icons of bookmark and history rows, in a private window too, and none from the page', async () => {
  const icons = { forUrl: url => (url.startsWith('https://acme.test/') ? 'data:image/png;base64,AA==' : null) };
  for (const isPrivate of [false, true]) {
    const each = setup({ shells: [fakeWindow({ private: isPrivate })], icons });
    await each.call(BUBBLE_CHANNELS.rows, each.shell.win.webContents, ANCHOR, [
      { kind: 'history', title: '', url: 'https://acme.test/a', icon: 'https://elsewhere.test/i.png' },
      { kind: 'bookmark', title: '', url: 'https://none.test/', icon: 'https://elsewhere.test/i.png' },
      { kind: 'search', title: 'x', url: 'https://acme.test/search' },
    ], -1);
    const { data } = await each.state();
    assert.deepEqual(data.rows.map(row => row.icon), ['data:image/png;base64,AA==', undefined, undefined]);
  }
});
