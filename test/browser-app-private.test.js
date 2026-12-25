// T-Agent Browser: private windows, with fakes and no Electron: the session that lives in memory and its clean-up, the window manager's two
// readers (what may see a private window has to ask), the session file and the closed-tab list without it, what tab search is given, what agent sessions are shown,
// the downloads list's private entries, the menu, the zoom and the UI's own decisions. "Private windows" in docs/design/browser-app-private.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

// ---- a fake Electron, as far as window.js and tabs.js use it ----

let ids = 0;
let focused = null;
const handlers = new Map();
function fakeContents(session = null) {
  const contents = Object.assign(new EventEmitter(), {
    id: ++ids, session, mainFrame: {}, sent: [], url: '', destroyed: false,
    send: (...args) => contents.sent.push(args), loadURL: url => { contents.url = url; return Promise.resolve(); }, getURL: () => contents.url,
    isDestroyed: () => contents.destroyed, isCrashed: () => false, focus() {}, reload() {}, setWindowOpenHandler(run) { contents.openHandler = run; },
    executeJavaScript: async () => false, setAudioMuted() {}, navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    close() { contents.destroyed = true; contents.emit('destroyed'); },
  });
  return contents;
}
const made = [];
class FakeWindow extends EventEmitter {
  static getFocusedWindow() { return focused; }
  constructor(options) {
    super();
    this.options = options;
    this.id = ++ids;
    this.webContents = fakeContents();
    this.gone = false;
    this.contentView = { getBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }), addChildView() {}, removeChildView() {} };
    made.push(this);
  }
  isDestroyed() { return this.gone; }
  isMinimized() { return false; }
  isFullScreen() { return false; }
  getBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; }
  getNormalBounds() { return this.getBounds(); }
  loadFile() {}
  show() {}
  showInactive() {}
  focus() { focused = this; this.emit('focus'); }
  close() { this.emit('close', { defaultPrevented: false }); this.gone = true; if (focused === this) focused = null; this.emit('closed'); }
}
class FakeView {
  constructor({ webPreferences }) { this.webContents = fakeContents(webPreferences.session); }
  setBounds() {}
  setVisible() {}
}
const electron = {
  BrowserWindow: FakeWindow, WebContentsView: FakeView, ipcMain: { handle: (channel, run) => handlers.set(channel, run), on() {} },
  screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 2000, height: 1200 } }], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 2000, height: 1200 } }) },
};
const load = Module._load;
Module._load = function patched(request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
const { createBrowser } = require('../main/window');
const { createPrivateSession, createIconFetcher, PARTITION } = require('../main/private-session');
const { createTabHost } = require('../main/bridge-host');
Module._load = load;

const { createDownloadList } = require('../main/downloads');
const { buildTemplate, flattenTemplate, createDispatcher } = require('../main/menu');
const { createZoomStore, createPrivateZoom } = require('../main/zoom-store');
const { createMemoryStore } = require('../main/site-permissions');
const { respond } = require('../main/internal-pages');
const { openLinkInFront } = require('../main/links');
const { CHANNELS, CHROME_CHANNELS } = require('../main/ipc-surface');
const { searchData } = require('../main/tab-search');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-private-'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async check => { for (let n = 0; n < 200; n += 1) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('not reached'); };

function fakeSession(calls = []) {
  const note = name => () => { calls.push(name); return Promise.resolve(); };
  return {
    calls,
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    clearData: note('clearData'), clearStorageData: note('clearStorageData'), clearCache: note('clearCache'), clearCodeCaches: note('clearCodeCaches'),
    clearSharedDictionaryCache: note('clearSharedDictionaryCache'), clearAuthCache: note('clearAuthCache'), clearHostResolverCache: note('clearHostResolverCache'),
    closeAllConnections: note('closeAllConnections'),
  };
}
const CLEARED = ['clearData', 'clearStorageData', 'clearCache', 'clearCodeCaches', 'clearSharedDictionaryCache', 'clearAuthCache', 'clearHostResolverCache', 'closeAllConnections'];

// A window manager with a private session, and its windows finished loading.
async function setup() {
  const dir = tmp();
  const profile = { name: 'profile' };
  const session = fakeSession();
  const partitions = [];
  const privateSession = createPrivateSession({ fromPartition: (name, options) => { partitions.push([name, options]); return session; } });
  const browser = createBrowser({ session: profile, userDataDir: dir, headless: true, privateSession, iconData: async url => `data:image/png;base64,${Buffer.from(url).toString('base64')}` });
  const open = async options => {
    const shell = browser.openWindow(options);
    shell.win.webContents.emit('did-finish-load');
    await shell.ready;
    shell.win.focus();
    return shell;
  };
  const saved = () => { browser.flushSession(); return fs.readFileSync(path.join(dir, 'session.json'), 'utf8'); };
  return { dir, profile, session, partitions, privateSession, browser, open, saved };
}
const eventOf = shell => ({ sender: shell.win.webContents, senderFrame: shell.win.webContents.mainFrame });
const contentsOf = shell => shell.tabs.activeContents();

test.afterEach(() => { focused = null; handlers.clear(); });

test('the private session is made with the first window, in memory, and cleaned when the last one has closed, not before', async () => {
  const session = fakeSession();
  const partitions = [];
  const dropped = [];
  const store = createPrivateSession({ fromPartition: (name, options) => { partitions.push([name, options]); return session; } });
  store.onEnd(() => dropped.push('notes'));
  assert.equal(store.current(), null);
  assert.equal(store.acquire(), session);
  assert.equal(store.acquire(), session);
  assert.deepEqual(partitions, [[PARTITION, { cache: false }]]);
  assert.ok(!PARTITION.startsWith('persist:'));
  store.release();
  await store.ready();
  assert.deepEqual([store.count(), session.calls, dropped], [1, [], []]);
  store.release();
  assert.deepEqual(dropped, ['notes'], 'the notes go at once');
  await store.ready();
  assert.deepEqual(session.calls, CLEARED);
  store.release();
  await store.ready();
  assert.deepEqual(session.calls, CLEARED, 'nothing more to close');
});

test('connections stay open while a private download runs, a page left over is closed first, and a failing step stops nothing', async () => {
  const session = fakeSession();
  session.clearCache = () => Promise.reject(new Error('no'));
  const popup = fakeContents(session);
  const other = fakeContents({});
  let running = true;
  const store = createPrivateSession({ fromPartition: () => session, allContents: () => [popup, other], log: { warn() {} } });
  store.keepConnectionsWhile(() => running);
  store.acquire();
  store.release();
  await store.ready();
  assert.deepEqual([popup.destroyed, other.destroyed], [true, false]);
  assert.ok(session.calls.includes('clearAuthCache') && !session.calls.includes('closeAllConnections'));
  store.settled();
  assert.ok(!session.calls.includes('closeAllConnections'));
  running = false;
  store.settled();
  assert.ok(session.calls.includes('closeAllConnections'));
});

test('tab icons of a private window are fetched with the private session, and only pictures come back', async () => {
  const asked = [];
  let type = 'image/png';
  const session = { fetch: async url => { asked.push(url); return { ok: true, headers: { get: () => type }, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }; } };
  const icon = createIconFetcher({ current: () => session });
  assert.equal(await icon('https://a.test/i.png'), 'data:image/png;base64,AQI=');
  type = 'text/html';
  assert.equal(await icon('https://a.test/i.png'), null);
  assert.equal(await icon('file:///etc/hosts'), null);
  assert.equal(await icon('data:image/gif;base64,AA=='), 'data:image/gif;base64,AA==');
  assert.equal(await createIconFetcher({ current: () => null })('https://a.test/i.png'), null);
  assert.deepEqual(asked, ['https://a.test/i.png', 'https://a.test/i.png']);
});

test('what reads the window manager sees normal windows only, and has to ask for the private ones', async () => {
  const { browser, open, session, profile } = await setup();
  const events = [];
  browser.onTabEvent((name, payload) => events.push(JSON.stringify([name, payload])));
  const normal = await open({ startUrl: 'https://normal.test/' });
  const secret = await open({ startUrl: 'https://secret.test/', private: true });
  assert.equal(contentsOf(normal).session, profile);
  assert.equal(contentsOf(secret).session, session);
  assert.equal(secret.win.options.backgroundColor, '#1c1229');
  assert.deepEqual(browser.allShells(), [normal]);
  assert.deepEqual(browser.everyShell(), [normal, secret]);
  assert.equal(browser.frontWindow(), normal, 'the private window is in front, and others still get the normal one');
  assert.equal(browser.frontAny(), secret);
  assert.equal(browser.shellOf(eventOf(secret)), null);
  assert.equal(browser.everyShellOf(eventOf(secret)), secret);
  assert.equal(browser.windowCount(), 2);
  assert.ok(browser.isPrivateTab(contentsOf(secret)) && !browser.isPrivateTab(contentsOf(normal)));
  contentsOf(secret).emit('page-title-updated', {}, 'Secret title');
  secret.tabs.create('https://secret.test/two');
  assert.ok(events.length > 0);
  assert.ok(!events.join().includes('secret.test') && !events.join().includes('Secret title'), 'no event about a private tab');
  // The ids come from their own range, so a normal one shows no gap.
  assert.ok(secret.id >= 1_000_000 && secret.tabs.activeContents() && secret.tabs.list().tabs.every(tab => tab.id >= 1_000_000_000));
  const next = await open({});
  assert.equal(next.id, normal.id + 1);
});

test('a link from another program opens in a normal window; File > Open File may use the private one in front', async () => {
  const { browser, open } = await setup();
  const secret = await open({ private: true });
  openLinkInFront(browser, 'https://from-mail.test/');
  assert.equal(browser.allShells().length, 1, 'only a private window was open: a new normal one');
  assert.equal(secret.tabs.count(), 1);
  secret.win.focus();
  openLinkInFront(browser, 'https://chosen.test/', { any: true });
  await tick();
  assert.equal(secret.tabs.count(), 2);
});

test('nothing of a private window goes to the session file or the closed-tab list, and Reopen Closed Tab uses a normal window', async () => {
  const { browser, open, saved } = await setup();
  const normal = await open({ startUrl: 'https://normal.test/' });
  const closedOne = normal.tabs.create('https://closed-normal.test/').id;
  normal.tabs.close(closedOne);
  const secret = await open({ startUrl: 'https://secret.test/', private: true });
  secret.tabs.close(secret.tabs.create('https://secret.test/closed').id);
  assert.ok(!saved().includes('secret.test'));
  assert.ok(saved().includes('normal.test'));
  assert.deepEqual(browser.closedList().map(entry => entry.url), ['https://closed-normal.test/']);
  browser.reopenClosed();
  assert.ok(normal.tabs.list().tabs.some(tab => tab.url === 'https://closed-normal.test/'));
  assert.equal(secret.tabs.count(), 1);
  secret.win.close();
  assert.deepEqual(browser.closedList(), []);
  assert.ok(!saved().includes('secret.test'));
});

test('tabs do not cross: moving is refused, dragging out and a page asking for a window stay private', async () => {
  const { browser, open, privateSession, session } = await setup();
  handlers.clear();
  browser.registerIpc();
  const normal = await open({ startUrl: 'https://normal.test/' });
  const secret = await open({ startUrl: 'https://secret.test/', private: true });
  const tab = secret.tabs.create('https://secret.test/two').id;
  const moveTo = handlers.get(CHANNELS.moveToWindow);
  assert.equal(await moveTo(eventOf(secret), tab, normal.id), false);
  assert.equal(await moveTo(eventOf(normal), normal.tabs.list().activeId, secret.id), false);
  assert.deepEqual((await handlers.get(CHANNELS.windows)(eventOf(secret))).map(item => item.windowId), [secret.id]);
  assert.deepEqual((await handlers.get(CHANNELS.windows)(eventOf(normal))).map(item => item.windowId), [normal.id]);
  assert.equal((await handlers.get(CHROME_CHANNELS.state)(eventOf(secret))).private, true);
  assert.equal((await handlers.get(CHROME_CHANNELS.state)(eventOf(normal))).private, false);
  const newId = await handlers.get(CHANNELS.detach)(eventOf(secret), tab, { x: 10, y: 10 });
  assert.ok(browser.everyShell().find(shell => shell.id === newId).private);
  assert.equal(privateSession.count(), 2);
  contentsOf(secret).openHandler({ url: 'https://secret.test/window', disposition: 'new-window', features: '' });
  await until(() => privateSession.count() === 3);
  assert.equal(browser.allShells().length, 1);
  for (const shell of browser.everyShell().filter(each => each.private)) shell.win.close();
  assert.equal(privateSession.count(), 0);
  await privateSession.ready();
  assert.deepEqual(session.calls, CLEARED);
});

test('a browser page asked for in a private window goes to a normal window by its name alone', async () => {
  const { browser, open } = await setup();
  const elsewhere = [];
  browser.setInternalOpener(url => elsewhere.push(url));
  const secret = await open({ private: true });
  secret.tabs.navigate(secret.tabs.list().activeId, 'tagent-browser://history/?q=secret');
  assert.equal(secret.tabs.create('tagent-browser://settings/'), null);
  assert.deepEqual(elsewhere, ['tagent-browser://history/', 'tagent-browser://settings/']);
  assert.equal(secret.tabs.count(), 1);
  const second = await open({ private: true, startUrl: 'tagent-browser://downloads/' });
  assert.equal(second.tabs.count(), 1, 'it still has its New Tab page');
  assert.equal(contentsOf(second).getURL(), 'tagent-browser://newtab/');
});

test('agent sessions are shown no private window: not its tabs, and no method acts on them', async () => {
  const { browser, open } = await setup();
  const normal = await open({ startUrl: 'https://normal.test/' });
  const secret = await open({ startUrl: 'https://secret.test/', private: true });
  const host = createTabHost({ browser });
  const id = secret.tabs.list().activeId;
  assert.deepEqual(host.tabs().map(tab => tab.windowId), [normal.id]);
  assert.equal(host.close(id), false);
  assert.equal(host.activate(id), false);
  assert.equal(host.tabIdOf(contentsOf(secret)), host.tabIdOf({}), 'as for a page that is no tab');
  assert.equal(secret.tabs.count(), 1);
});

test('a private tab has its icon as data only', async () => {
  const { open } = await setup();
  const secret = await open({ startUrl: 'https://secret.test/', private: true });
  contentsOf(secret).emit('page-favicon-updated', {}, ['https://secret.test/favicon.ico']);
  await until(() => secret.tabs.list().tabs[0].favicon);
  assert.match(secret.tabs.list().tabs[0].favicon, /^data:image\/png;base64,/);
  assert.ok(!secret.win.webContents.sent.some(args => JSON.stringify(args).includes('favicon.ico')), 'the address never reaches the window\'s page');
});

test('the downloads list never writes a private entry, and drops it when the private session ends', () => {
  const dir = tmp();
  const list = createDownloadList({ dir, fs });
  list.add({ url: 'https://normal.test/a.zip', filename: 'a.zip', path: '/tmp/a.zip', state: 'completed' });
  list.add({ url: 'https://secret.test/b.zip', filename: 'b.zip', path: '/tmp/b.zip', state: 'completed', private: true });
  list.flush();
  assert.equal(list.list().length, 2);
  assert.ok(!fs.readFileSync(list.file, 'utf8').includes('secret.test'));
  assert.equal(list.dropPrivate(), 1);
  assert.deepEqual(list.list().map(entry => entry.filename), ['a.zip']);
});

test('File > New Private Window, its accelerator, and a zoom that is not saved in it', () => {
  const file = buildTemplate().find(menu => menu.label === 'File');
  const at = file.submenu.findIndex(item => item.id === 'newPrivateWindow');
  assert.equal(file.submenu[at - 1].id, 'newWindow');
  assert.equal(flattenTemplate(buildTemplate()).find(item => item.id === 'newPrivateWindow').accelerator, 'CmdOrCtrl+Shift+N');
  const saved = createZoomStore({ dir: tmp(), fs });
  saved.set('a.test', 150);
  const temporary = createPrivateZoom(saved);
  assert.equal(temporary.get('a.test'), 150, 'the saved level counts');
  let factor = 1.5;
  const contents = { getURL: () => 'https://a.test/', getZoomFactor: () => factor, setZoomFactor: value => { factor = value; } };
  const shell = { private: true, contents: () => contents, send() {} };
  const dispatcher = createDispatcher({ current: () => shell, zoom: saved, privateZoom: temporary });
  dispatcher.dispatch('zoomIn');
  assert.ok(temporary.get('a.test') > 150);
  assert.equal(saved.get('a.test'), 150);
  temporary.clear();
  assert.equal(temporary.get('a.test'), 150);
});

test('permission answers of private windows are in memory, and the private session serves the New Tab page alone', () => {
  const answers = createMemoryStore();
  assert.equal(answers.set('https://a.test', 'camera', 'allow'), true);
  assert.equal(answers.get('https://a.test', 'camera'), 'allow');
  answers.clear();
  assert.equal(answers.get('https://a.test', 'camera'), undefined);
  const read = () => Buffer.from('x');
  assert.equal(respond('tagent-browser://newtab/', read, ['newtab']).status, 200);
  assert.equal(respond('tagent-browser://history/', read, ['newtab']).status, 404);
  assert.equal(respond('tagent-browser://history/', read).status, 200);
});

test('the UI of a private window: the chip, no extension or session parts, its tab names and only data icons', async () => {
  const { windowParts, tabLabel, iconSource } = await import('../ui/model.mjs');
  assert.deepEqual(windowParts(true), { extensions: false, sessions: false, chip: true });
  assert.deepEqual(windowParts(false), { extensions: true, sessions: true, chip: false });
  assert.deepEqual(windowParts(null), { extensions: false, sessions: false, chip: false });
  assert.equal(tabLabel({ title: '', url: 'tagent-browser://newtab/' }, true), 'New private tab');
  assert.equal(tabLabel({ title: 'New Tab', url: 'tagent-browser://newtab/' }, true), 'New private tab');
  assert.equal(tabLabel({ title: 'New Tab', url: 'tagent-browser://newtab/' }, false), 'New Tab');
  assert.equal(tabLabel({ title: 'A page', url: 'https://a.test/' }, true), 'A page');
  assert.equal(iconSource({ favicon: 'https://a.test/i.png' }, true), null);
  assert.equal(iconSource({ favicon: 'data:image/png;base64,AA==' }, true), 'data:image/png;base64,AA==');
  assert.equal(iconSource({ favicon: 'https://a.test/i.png' }, false), 'https://a.test/i.png');
});

test('tab search: a normal window is given the tabs of the normal windows only, a private one those of the private ones, and no closed tabs', async () => {
  const { browser, open } = await setup();
  const first = await open({ startUrl: 'https://one.test/' });
  const hidden = await open({ private: true, startUrl: 'https://hidden.test/' });
  const second = await open({ startUrl: 'https://two.test/' });
  second.tabs.create('https://three.test/');
  const gone = [];
  browser.onShellTabEvent((shell, name) => { if (name === 'gone') gone.push(shell.id); });
  second.tabs.close(second.tabs.create('https://closed.test/').id);
  hidden.tabs.close(hidden.tabs.create('https://hidden-closed.test/').id);

  const normal = searchData(browser, second, 5000);
  assert.deepEqual(normal.tabs.map(row => [row.windowId, row.url]), [
    [second.id, 'https://two.test/'], [second.id, 'https://three.test/'], [first.id, 'https://one.test/'],
  ], 'its own window first, in the order of the strip');
  assert.deepEqual(normal.closed.map(row => row.url), ['https://closed.test/']);
  assert.ok(normal.closed[0].key > 0 && normal.closed[0].at > 0);
  assert.deepEqual(Object.keys(normal.tabs[0]).sort(), ['agent', 'audible', 'favicon', 'id', 'muted', 'title', 'url', 'windowId']);
  assert.deepEqual([normal.private, normal.windowId, normal.now], [false, second.id, 5000]);
  assert.doesNotMatch(JSON.stringify(normal), /hidden/);

  const own = searchData(browser, hidden, 5000);
  assert.deepEqual(own.tabs.map(row => row.url), ['https://hidden.test/']);
  assert.deepEqual(own.closed, []);

  // A closed tab comes back by its key, wherever it is in the list by then.
  first.tabs.close(first.tabs.create('https://later.test/').id);
  const back = browser.reopenClosedKey(normal.closed[0].key);
  assert.equal(back.url, 'https://closed.test/');
  assert.ok(second.tabs.has(back.id), 'in the window it was closed in');
  assert.equal(browser.reopenClosedKey(normal.closed[0].key), null);
  assert.deepEqual(browser.closedList().map(entry => entry.url), ['https://later.test/']);

  first.win.close();
  assert.deepEqual(gone, [first.id], 'a closed window is told, its tabs have no events of their own');
});
