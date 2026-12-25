// Local files: only the person opens one. main/local-files.js, the tab rules of main/tabs.js (run here with a stand-in for Electron's views),
// what agent sessions see, a document from Finder, the session and the toolbar. "Local files" in docs/design/browser-app-shell.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { isFileUrl, fileUrlFromInput, displayPath, openFileFilters } = require('../main/local-files');
const { resolveDocument, createLinkInbox, openLinkInFront } = require('../main/links');
const { ClosedTabStack, buildSnapshot, parseSnapshot } = require('../main/session-restore');
const { decide } = require('../main/site-permissions');

// ---- local-files.js ----

test('typed text names a local file: an address, an absolute path or ~/; nothing else', () => {
  const home = '/Users/p';
  const url = text => fileUrlFromInput(text, { home });
  assert.equal(url('file:///Users/p/a.html'), 'file:///Users/p/a.html');
  assert.equal(url('  /tmp/a b#1.html '), 'file:///tmp/a%20b%231.html');
  assert.equal(url('~/notes/x.pdf'), 'file:///Users/p/notes/x.pdf');
  for (const text of ['a.html', './a.html', '../a', '~', '~other/a', '//host/a', 'file://server/share/a', 'https://a.test/', 'javascript:1', 'data:text/plain,a', 'example.com', 'two words', '', '/a\u0000b', `/${'x'.repeat(9000)}`]) {
    assert.equal(url(text), null, text.slice(0, 40));
  }
});

test('the path of a file address, and the filters of the Open File dialog', () => {
  assert.equal(displayPath('file:///tmp/a%20b.html#top'), '/tmp/a b.html');
  assert.equal(displayPath('https://a.test/'), '');
  assert.equal(isFileUrl('FILE:///x'), true);
  assert.equal(isFileUrl('file://server/x'), false);
  const filters = openFileFilters();
  assert.equal(filters[0].name, 'All supported files');
  assert.deepEqual(filters[0].extensions, filters.slice(1).flatMap(filter => filter.extensions));
  assert.ok(['html', 'pdf', 'svg', 'json', 'wav'].every(extension => filters[0].extensions.includes(extension)));
});

// ---- the tab rules (main/tabs.js with stand-in views) ----

class Contents extends EventEmitter {
  constructor() {
    super();
    this.url = '';
    this.loaded = [];
    this.navigationHistory = { canGoBack: () => false, canGoForward: () => false, getAllEntries: () => (this.url ? [{ url: this.url }] : []), getActiveIndex: () => 0, restore: async () => {} };
  }
  loadURL(url) { this.url = url; this.loaded.push(url); return Promise.resolve(); }
  getURL() { return this.url; }
  setWindowOpenHandler(handler) { this.openHandler = handler; }
  isDestroyed() { return false; }
  focus() {}
  close() {}
}

function loadTabs() {
  const electron = require.resolve('electron');
  const saved = require.cache[electron];
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { WebContentsView: class { constructor() { this.webContents = new Contents(); } setBounds() {} setVisible() {} } } };
  delete require.cache[require.resolve('../main/tabs')];
  try { return require('../main/tabs').createTabs; } finally { if (saved) require.cache[electron] = saved; else delete require.cache[electron]; }
}

function makeTabs(options = {}) {
  const createTabs = loadTabs();
  let next = 1;
  const win = { isDestroyed: () => false, webContents: { focus() {} }, contentView: { getBounds: () => ({ width: 800, height: 600 }), addChildView() {}, removeChildView() {} } };
  return createTabs({ win, session: {}, topInset: 80, emit: () => {}, allocateId: () => next++, ...options });
}

// What a page's own navigation does: the guard hears it first and may stop it.
function follow(contents, event, url) {
  let stopped = false;
  contents.emit(event, { preventDefault: () => { stopped = true; }, url, isMainFrame: true }, url);
  return !stopped;
}

test('without `local`, no path or file address opens a file', () => {
  const tabs = makeTabs();
  assert.equal(tabs.create('file:///etc/hosts'), null);
  const { id } = tabs.create('https://a.test/');
  const contents = tabs.contentsFor(id);
  assert.equal(tabs.navigate(id, 'file:///etc/hosts'), null);
  assert.match(tabs.navigate(id, '/etc/hosts'), /^https:\/\//, 'a path is searched for, as before');
  assert.ok(contents.loaded.every(url => !isFileUrl(url)));
});

test("a web page cannot send its tab to a file, also in a local tab, and nobody else's loadURL can", async () => {
  const tabs = makeTabs();
  const web = tabs.contentsFor(tabs.create('https://a.test/').id);
  for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) assert.equal(follow(web, event, 'file:///etc/hosts'), false, event);
  assert.equal(web.openHandler({ url: 'file:///etc/hosts', features: '', disposition: 'foreground-tab' }).action, 'deny');
  assert.equal(tabs.count(), 1);
  await assert.rejects(web.loadURL('file:///etc/hosts'), /cannot be opened/);

  const local = tabs.contentsFor(tabs.create('/tmp/a.html', { local: true }).id);
  assert.deepEqual(local.loaded, ['file:///tmp/a.html']);
  // The extension library's chrome.tabs.update goes through loadURL: refused in a local tab too.
  await assert.rejects(local.loadURL('file:///etc/hosts'), /cannot be opened/);
  assert.equal(follow(local, 'will-navigate', 'file:///tmp/b.html'), true, 'a link to another local file');
  assert.equal(follow(local, 'will-redirect', 'file:///tmp/b.html'), false, 'never by a redirect');
  assert.equal(follow(local, 'will-navigate', 'https://a.test/'), true, 'a link to the web');
  local.url = 'https://a.test/';
  assert.equal(follow(local, 'will-navigate', 'file:///tmp/a.html'), false, 'the web page in that tab may not go back to a file by itself');
});

test('a local tab: the address field, a new tab link between local files, a duplicate and a restored tab', () => {
  const tabs = makeTabs();
  const first = tabs.create('https://a.test/');
  assert.equal(tabs.navigate(first.id, '/tmp/a.html', { local: true }), 'file:///tmp/a.html');
  const contents = tabs.contentsFor(first.id);
  assert.equal(contents.url, 'file:///tmp/a.html');
  assert.equal(contents.taLocal, true);
  assert.equal(tabs.historyOf(first.id).entries.length, 1);
  contents.openHandler({ url: 'file:///tmp/b.html', features: '', disposition: 'background-tab' });
  assert.equal(tabs.count(), 2);
  const restored = tabs.create('file:///tmp/c.html', { local: true, lazy: true, activate: false });
  assert.deepEqual(tabs.contentsFor(restored.id).loaded, []);
  tabs.activate(restored.id);
  assert.deepEqual(tabs.contentsFor(restored.id).loaded, ['file:///tmp/c.html']);
});

test('a local file never opens in a tab an agent session has: it gets a tab of its own', () => {
  let held = null;
  const tabs = makeTabs({ held: id => id === held });
  const owned = tabs.create('https://a.test/');
  held = owned.id;
  assert.equal(tabs.navigate(owned.id, '/tmp/a.html', { local: true }), 'file:///tmp/a.html');
  assert.equal(tabs.count(), 2);
  assert.equal(tabs.contentsFor(owned.id).url, 'https://a.test/');
  held = null;
  const marked = tabs.create('https://b.test/');
  tabs.setAgent(marked.id, true);
  tabs.navigate(marked.id, '/tmp/b.html', { local: true });
  assert.equal(tabs.contentsFor(marked.id).url, 'https://b.test/');
});

// ---- what agent sessions see (bridge-host.js) ----

test('a tab that shows a local file does not exist for agent sessions', async () => {
  const { createTabHost } = require('../main/bridge-host');
  const tabs = makeTabs();
  const web = tabs.create('https://a.test/');
  const file = tabs.create('/tmp/secret.html', { local: true });
  const host = createTabHost({ browser: { allShells: () => [{ id: 1, tabs }], frontWindow: () => ({ id: 1, tabs }) } });
  assert.deepEqual(host.tabs().map(tab => tab.id), [web.id]);
  assert.equal(host.tab(file.id), null);
  assert.throws(() => host.contents(file.id), /no such tab/);
  assert.equal(host.close(file.id), false);
  assert.equal(host.activate(file.id), false);
  assert.equal(tabs.has(file.id), true);
  await assert.rejects(host.navigate(file.id, { url: 'https://a.test/', action: 'go', wait: 'none' }), /no such tab/);
  await assert.rejects(host.page(file.id, 'snapshot', {}), /no such tab/);
  await assert.rejects(host.open('file:///etc/hosts'), /cannot be opened/);
  await assert.rejects(host.navigate(web.id, { url: 'file:///etc/hosts', action: 'go', wait: 'none' }), /cannot be opened/);
  // Back may not land on a file the person had opened in the tab before.
  const contents = tabs.contentsFor(web.id);
  contents.navigationHistory.getAllEntries = () => [{ url: 'file:///tmp/a.html' }, { url: 'https://a.test/' }];
  contents.navigationHistory.getActiveIndex = () => 1;
  await assert.rejects(host.navigate(web.id, { action: 'back', wait: 'none' }), /cannot be opened/);
});

test('a tab in which the person opened a local file stays unknown to sessions while it shows a web page', async () => {
  const { createTabHost } = require('../main/bridge-host');
  const { createGateControl } = require('../main/gate-control');
  const { loadShared } = require('../main/bridge-commands');
  const tabs = makeTabs();
  const web = tabs.create('https://a.test/');
  const { id } = tabs.create('/tmp/secret.html', { local: true });
  const contents = tabs.contentsFor(id);
  const host = createTabHost({ browser: { allShells: () => [{ id: 1, tabs }], frontWindow: () => ({ id: 1, tabs }) } });
  tabs.navigate(id, 'https://b.test/', { local: true });
  assert.equal(contents.getURL(), 'https://b.test/');
  assert.equal(contents.taLocal, true);
  assert.deepEqual(host.tabs().map(tab => tab.id), [web.id]);
  assert.equal(host.tab(id), null);
  assert.throws(() => host.contents(id), /no such tab/);
  for (const name of ['page', 'evaluate', 'screenshot', 'mouse', 'keys']) await assert.rejects(host[name](id, {}), /no such tab/, name);
  assert.deepEqual([host.personOnly(id), host.personOnly(web.id), host.personOnly(99)], [true, false, false]);
  const control = createGateControl({ host, shared: await loadShared() });
  assert.deepEqual(control.view(id), { tabId: id, controlled: false, handable: false, local: true });
  assert.deepEqual(control.view(web.id), { tabId: web.id, controlled: false, handable: true });
  assert.equal(control.view(99), null);
  assert.throws(() => control.handOver(id, { key: 'eng|1|a' }, 'ask'), { code: 'TAB_NOT_FOUND' });
  // Sessions no longer see the tab, and its debugger can still be detached.
  let attached = true;
  contents.debugger = { isAttached: () => attached, detach: () => { attached = false; } };
  assert.equal(host.detach(id), true);
  assert.equal(attached, false);
});

test("a session's tab the person took over: a typed path opens in a new tab and the session's tab gets no mark", async () => {
  const { createTabHost } = require('../main/bridge-host');
  const { createGateControl } = require('../main/gate-control');
  const { loadShared } = require('../main/bridge-commands');
  let owns = () => false; // ownsContents of bridge-host.js
  const tabs = makeTabs({ held: (_id, contents) => owns(contents) });
  const host = createTabHost({ browser: { allShells: () => [{ id: 1, tabs }], frontWindow: () => ({ id: 1, tabs }) } });
  const { id } = tabs.create('https://a.test/');
  const control = createGateControl({ host, shared: await loadShared() });
  owns = contents => control.owners.has(host.tabIdOf(contents));
  control.adopt(id, { key: 'eng|1|a' });
  assert.equal(control.takeOver(id), true);
  assert.equal(tabs.navigate(id, '/tmp/a.html', { local: true }), 'file:///tmp/a.html');
  assert.equal(tabs.count(), 2);
  assert.equal(tabs.contentsFor(id).getURL(), 'https://a.test/');
  assert.notEqual(tabs.contentsFor(id).taLocal, true);
  assert.equal(host.tab(id).id, id);
});

test('a tab that is still recorded after Take back: a typed path opens in a new tab and the recorded tab keeps its page', async () => {
  const { createTabHost } = require('../main/bridge-host');
  const { createCommands, loadShared } = require('../main/bridge-commands');
  let holds = () => false; // ownsContents of bridge-host.js
  const tabs = makeTabs({ held: (_id, contents) => holds(contents) });
  const host = createTabHost({ browser: { allShells: () => [{ id: 1, tabs }], frontWindow: () => ({ id: 1, tabs }) } });
  const { id } = tabs.create('https://a.test/');
  const contents = tabs.contentsFor(id);
  let attached = false;
  contents.debugger = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => { attached = true; },
    detach: () => { attached = false; },
    sendCommand: async () => ({}),
  });
  const commands = createCommands({ host, shared: await loadShared(), loadRecorder: async () => 'function () {}' });
  holds = each => { const tab = host.tabIdOf(each); return commands.control.owners.has(tab) || commands.isRecording(tab); };
  commands.setWelcome({ features: ['session.bind'], ownOrigins: [] });
  const session = { key: 'eng|1|a' };
  commands.control.adopt(id, session);
  await commands.dispatch({ method: 'record.start', params: { tab_id: id }, session });
  assert.equal(commands.control.takeBack(id), true);
  assert.equal(commands.ownerOf(id), null);
  assert.equal(commands.isRecording(id), true);
  assert.equal(tabs.navigate(id, '/tmp/a.html', { local: true }), 'file:///tmp/a.html');
  assert.equal(tabs.count(), 2);
  assert.equal(contents.getURL(), 'https://a.test/');
  assert.notEqual(contents.taLocal, true);
  commands.hide(id); // ends the recording's send timer
  assert.equal(commands.isRecording(id), false);
  // The app's own check asks the same.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'main', 'bridge-host.js'), 'utf8'), /const ownsContents = .*commands\?\.isRecording\(id\)/);
});

test('the loader past the guard loads only local files', async () => {
  const tabs = makeTabs();
  const contents = tabs.contentsFor(tabs.create('/tmp/a.html', { local: true }).id);
  for (const url of ['https://a.test/', 'javascript:1', 'file://server/x', 'tagent-browser://history', '']) await assert.rejects(contents.taLoadFile(url), /cannot be opened/, url);
  await contents.taLoadFile('file:///tmp/b.html');
  assert.deepEqual(contents.loaded, ['file:///tmp/a.html', 'file:///tmp/b.html']);
});

// ---- a document from Finder (links.js) ----

test('a document from Finder: an existing regular file with an absolute path; a .webloc gives its web link', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-local-'));
  try {
    const page = path.join(dir, 'a b.html');
    fs.writeFileSync(page, 'x');
    assert.equal(displayPath(await resolveDocument(page)), page);
    for (const bad of [dir, path.join(dir, 'none.html'), 'a.html', '', null]) assert.equal(await resolveDocument(bad), '', String(bad));
    const webloc = path.join(dir, 'x.webloc');
    fs.writeFileSync(webloc, 'x');
    const plutil = url => (file, args, _options, done) => done(null, JSON.stringify({ URL: url }));
    assert.equal(await resolveDocument(webloc, { execFile: plutil('https://a.test/p') }), 'https://a.test/p');
    for (const url of ['file:///etc/hosts', 'javascript:1', undefined]) assert.equal(await resolveDocument(webloc, { execFile: plutil(url) }), '', String(url));
    assert.equal(await resolveDocument(webloc, { execFile: (_f, _a, _o, done) => done(new Error('bad')) }), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('open-file before the app is ready waits in the inbox', () => {
  const app = Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => true, exit() {} });
  const inbox = createLinkInbox({ app });
  let prevented = false;
  app.emit('open-file', { preventDefault: () => { prevented = true; } }, '/tmp/a.html');
  app.emit('open-file', {}, 'relative.html');
  const opened = [];
  inbox.attach(() => {}, file => opened.push(file));
  app.emit('open-file', {}, '/tmp/b.pdf');
  assert.equal(prevented, true);
  assert.deepEqual(opened, ['/tmp/a.html', '/tmp/b.pdf']);
});

test('a document opens as a local tab of the window in front, or in a window of its own', () => {
  const made = [];
  openLinkInFront({ frontWindow: () => ({ tabs: { create: (...args) => made.push(args) } }) }, 'file:///tmp/a.html', { local: true });
  openLinkInFront({ frontWindow: () => null, openWindow: options => made.push(options) }, 'file:///tmp/a.html', { local: true });
  assert.deepEqual(made, [['file:///tmp/a.html', { local: true }], { restore: { tabs: [{ url: 'file:///tmp/a.html', title: '' }], activeIndex: 0 } }]);
});

// ---- the session, the permissions, the toolbar ----

test('the session file and the closed-tab list keep a local tab', () => {
  const snapshot = buildSnapshot({ windows: [{ bounds: null, activeIndex: 0, tabs: [{ url: 'file:///tmp/a.html', title: 'A' }] }] });
  assert.equal(parseSnapshot(JSON.stringify(snapshot)).windows[0].tabs[0].url, 'file:///tmp/a.html');
  const stack = new ClosedTabStack();
  assert.equal(stack.push({ url: 'file:///tmp/a.html', title: 'A' }), true);
});

test('a local page gets no permission a site is asked about, and it has no history entry or bookmark', async () => {
  for (const permission of ['geolocation', 'notifications', 'media', 'clipboard-read']) {
    assert.equal(decide({ permission, origin: null, topOrigin: null }).verdict, 'deny', permission);
  }
  const { recordable } = require('../main/history');
  assert.equal(recordable('file:///tmp/a.html'), false);
  const { canBookmark, lockState, addressText } = await import('../ui/model.mjs');
  assert.equal(canBookmark('file:///tmp/a.html'), false);
  assert.equal(lockState('file:///tmp/a.html'), 'file');
  assert.equal(addressText('file:///tmp/a%20b.html#top'), '/tmp/a b.html');
});

test('the person\'s own channels are the ones that pass `local`', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', 'main', file), 'utf8');
  for (const file of ['bridge-host.js', 'bridge-commands.js', 'extensions.js', 'data-host.js', 'bookmark-menus.js', 'site-host.js']) {
    assert.doesNotMatch(read(file), /\blocal: (true|isFileUrl)/, file);
  }
});
