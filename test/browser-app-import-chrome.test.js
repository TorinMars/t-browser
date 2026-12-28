// Item E.2 of T-Agent Browser: the import from Chrome (main/import-chrome.js, with bookmarks.importTree and history.importVisits) and the
// bookmark sync between engines (services/browser-bookmarks.js, main/bookmark-sync.js, the app's route). Fixtures only, written into
// temporary folders: the person's Chrome is never read. "Import from Chrome" and "Bookmark sync" in docs/design/browser-app-data.md. No Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const { createBookmarkStore, BAR, OTHER } = require('../main/bookmarks');
const { createHistory } = require('../main/history');
const chrome = require('../main/import-chrome');
const { createBookmarkSync } = require('../main/bookmark-sync');
const { skipTAgent, tAgent } = require('./helpers/t-agent');
// The engine side of the sync, in t-agent: the sync cases are skipped without T_AGENT_DIR.
const { createBrowserBookmarks } = tAgent('services/browser-bookmarks') || {};
const { createBrowserBookmarksRouter } = tAgent('routes/browser-ext') || {};
const { memoryDb } = tAgent('test/helpers/fake-browser-ext') || {};

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chrome-import-'));
const chromeTime = ms => String((BigInt(ms) + 11644473600000n) * 1000n);
const T = Date.parse('2026-01-02T03:04:05Z');
const url = (name, address) => ({ type: 'url', name, url: address, date_added: chromeTime(T) });
const folder = (name, children) => ({ type: 'folder', name, children, date_added: chromeTime(T) });

function fixture() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 1': { name: 'Work' }, Default: { name: 'Me' }, '../x': { name: 'bad' }, 'Profile 2': { name: 'Empty' } } } }));
  for (const profile of ['Default', 'Profile 1']) fs.mkdirSync(path.join(dir, profile));
  fs.writeFileSync(path.join(dir, 'Default', 'Bookmarks'), JSON.stringify({ roots: {
    bookmark_bar: folder('Bookmarks Bar', [url('A', 'https://a.test/'), url('A again', 'https://a.test/'), folder('Dev', [url('B', 'https://b.test/'), url('A in Dev', 'https://a.test/')]), url('Script', 'javascript:alert(1)')]),
    other: folder('Other', [url('C', 'https://c.test/')]),
    synced: folder('Mobile', [url('D', 'https://d.test/')]),
  } }));
  const database = new DatabaseSync(path.join(dir, 'Default', 'History'));
  database.exec(`CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
    CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, transition INTEGER);
    INSERT INTO urls VALUES (1, 'https://a.test/', 'Page A'), (2, 'https://frame.test/', 'Frame'), (3, 'chrome://settings/', 'Settings');`);
  const insert = database.prepare('INSERT INTO visits (url, visit_time, transition) VALUES (?, ?, ?)');
  insert.run(1, BigInt(chromeTime(T)), 1);
  insert.run(1, BigInt(chromeTime(T + 60000)), 0x30000000);
  insert.run(2, BigInt(chromeTime(T)), 3);
  insert.run(3, BigInt(chromeTime(T)), 1);
  database.close();
  return dir;
}

const stores = () => {
  const dir = tmp();
  return { bookmarks: createBookmarkStore({ dir, fs }), history: createHistory({ file: ':memory:' }) };
};
const titles = nodes => nodes.map(node => (node.kind === 'folder' ? [node.title, titles(node.children)] : node.title));

test('profiles come from Local State; only folders with something to import are listed, and no other path is taken', () => {
  const importer = chrome.createChromeImporter({ dir: fixture(), ...stores() });
  assert.deepEqual(importer.profiles(), [{ id: 'Default', name: 'Me' }]);
  assert.deepEqual(importer.run({ profile: '../x', bookmarks: true }).errors, ['profile']);
  assert.deepEqual(chrome.createChromeImporter({ dir: tmp(), ...stores() }).profiles(), []);
});

test('import: folders are kept, duplicates in one folder are skipped, a second run adds nothing, visits keep their times', () => {
  const dir = fixture();
  const { bookmarks, history } = stores();
  const temp = tmp();
  const importer = chrome.createChromeImporter({ dir, bookmarks, history, tmp: temp });
  const first = importer.run({ profile: 'Default', bookmarks: true, history: true });
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.bookmarks, { added: 5, folders: 2, duplicates: 1, unsupported: 1, full: 0 });
  assert.deepEqual(first.history, { added: 2, duplicates: 0, unsupported: 1 });
  const [bar, other] = bookmarks.tree();
  assert.deepEqual(titles(bar.children), ['A', ['Dev', ['B', 'A in Dev']]]);
  assert.deepEqual(titles(other.children), ['C', [chrome.MOBILE_TITLE, ['D']]]);
  assert.equal(bar.children[0].addedAt, T);
  assert.deepEqual(history.query().entries.map(entry => [entry.url, entry.time]), [['https://a.test/', T + 60000], ['https://a.test/', T]]);
  assert.deepEqual(history.suggest('a.test')[0].visits, 2);
  const second = importer.run({ profile: 'Default', bookmarks: true, history: true });
  assert.deepEqual(second.bookmarks, { added: 0, folders: 0, duplicates: 6, unsupported: 1, full: 0 });
  assert.deepEqual(second.history, { added: 0, duplicates: 2, unsupported: 1 });
  assert.deepEqual(fs.readdirSync(temp), [], 'the copies are removed');
});

test('import: two engines that import the same profile hold one copy after a merge; a deleted bookmark can be imported again', () => {
  const dir = fixture();
  const one = stores();
  const two = stores();
  for (const each of [one, two]) chrome.createChromeImporter({ dir, ...each }).run({ profile: 'Default', bookmarks: true });
  one.bookmarks.merge(two.bookmarks.exportRecords());
  assert.equal(one.bookmarks.all().filter(record => record.kind === 'bookmark').length, 5);
  const [bar] = one.bookmarks.tree();
  one.bookmarks.remove(bar.children[0].id);
  assert.equal(chrome.createChromeImporter({ dir, ...one }).run({ profile: 'Default', bookmarks: true }).bookmarks.added, 1);
});

test('import: a damaged file is an error for that part only; no file of passwords is read', () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 'Default', 'Login Data'), 'secret');
  fs.writeFileSync(path.join(dir, 'Default', 'Bookmarks'), '{ broken');
  const read = [];
  const fsImpl = { ...fs, copyFileSync: (from, to) => { read.push(path.basename(from)); fs.copyFileSync(from, to); } };
  const out = chrome.createChromeImporter({ dir, fsImpl, ...stores() }).run({ profile: 'Default', bookmarks: true, history: true });
  assert.deepEqual(out.errors, ['bookmarks']);
  assert.equal(out.history.added, 2);
  assert.deepEqual([...new Set(read)].sort(), ['Bookmarks', 'History']);
});

const bookmarkFile = (bar, other = [], mobile = []) => JSON.stringify({ roots: { bookmark_bar: folder('Bookmarks Bar', bar), other: folder('Other', other), synced: folder('Mobile', mobile) } });
// A Chrome folder with one profile, Default, holding the given files.
function profileWith(files) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'Default'));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'Default', name), content);
  return dir;
}

test('import: a profile with only the account\'s bookmarks is offered and imported', () => {
  const each = stores();
  const importer = chrome.createChromeImporter({ dir: profileWith({ AccountBookmarks: bookmarkFile([url('A', 'https://a.test/')]) }), ...each });
  assert.deepEqual(importer.profiles(), [{ id: 'Default', name: 'Default' }]);
  const out = importer.run({ profile: 'Default', bookmarks: true, history: true });
  assert.deepEqual(out.errors, []);
  assert.equal(out.bookmarks.added, 1);
  assert.deepEqual(out.history, { added: 0, duplicates: 0, unsupported: 0 });
});

test('import: both bookmark files are merged root by root, an address in the same folder is kept once', () => {
  const dir = profileWith({
    Bookmarks: bookmarkFile([url('A', 'https://a.test/'), folder('Dev', [url('B', 'https://b.test/')])], [url('C', 'https://c.test/')], [url('D', 'https://d.test/')]),
    AccountBookmarks: bookmarkFile([url('A', 'https://a.test/'), folder('Dev', [url('B', 'https://b.test/'), url('E', 'https://e.test/')])], [url('F', 'https://f.test/')], [url('D', 'https://d.test/'), url('G', 'https://g.test/')]),
  });
  const each = stores();
  const out = chrome.createChromeImporter({ dir, ...each }).run({ profile: 'Default', bookmarks: true });
  assert.deepEqual(out, { errors: [], bookmarks: { added: 7, folders: 2, duplicates: 3, unsupported: 0, full: 0 } });
  const [bar, other] = each.bookmarks.tree();
  assert.deepEqual(titles(bar.children), ['A', ['Dev', ['B', 'E']]]);
  assert.deepEqual(titles(other.children), ['C', [chrome.MOBILE_TITLE, ['D', 'G']], 'F']);
});

test('import: one damaged bookmark file leaves the other imported and is reported', () => {
  for (const [damaged, good] of [['Bookmarks', 'AccountBookmarks'], ['AccountBookmarks', 'Bookmarks']]) {
    const dir = profileWith({ [damaged]: '{ broken', [good]: bookmarkFile([url('A', 'https://a.test/')]) });
    const out = chrome.createChromeImporter({ dir, ...stores() }).run({ profile: 'Default', bookmarks: true });
    assert.deepEqual(out.errors, ['bookmarksPart']);
    assert.equal(out.bookmarks.added, 1);
  }
  const dir = profileWith({ Bookmarks: bookmarkFile([]), AccountBookmarks: '{ broken' });
  assert.deepEqual(chrome.createChromeImporter({ dir, ...stores() }).run({ profile: 'Default', bookmarks: true }), { errors: ['bookmarks'] });
});

test('import: neither bookmark file, or empty ones, give zero counts and no error', () => {
  const zero = { added: 0, folders: 0, duplicates: 0, unsupported: 0, full: 0 };
  for (const files of [{ History: '' }, { Bookmarks: bookmarkFile([]), AccountBookmarks: bookmarkFile([]) }]) {
    const out = chrome.createChromeImporter({ dir: profileWith(files), ...stores() }).run({ profile: 'Default', bookmarks: true });
    assert.deepEqual(out, { errors: [], bookmarks: zero });
  }
});

test('a test run of the app never looks at the person\'s Chrome', () => {
  assert.equal(chrome.chromeDir({ env: { TAGENT_BROWSER_USER_DATA: '/x' } }), path.join('/x', 'no-chrome'));
  assert.equal(chrome.chromeDir({ env: { TAGENT_BROWSER_CHROME_DIR: '/fixture' } }), '/fixture');
  assert.equal(chrome.chromeDir({ env: {}, homedir: () => '/h' }), '/h/Library/Application Support/Google/Chrome');
});

// ---- the sync ----

const record = (id, updatedAt, extra = {}) => ({ id, kind: 'bookmark', parentId: 'bar', position: 1, title: id, url: `https://${id}.test/`, addedAt: 1, updatedAt, ...extra });
const engine = (options = {}) => {
  const changes = [];
  const service = createBrowserBookmarks({ db: memoryDb(), changed: () => changes.push(1), ...options });
  return { ...service, changes };
};
const ids = value => value.records.map(item => `${item.id}:${item.title}${item.deleted ? ':deleted' : ''}`);

test('sync between engines: both sides keep everything, the newer wins per record, a deletion stays, and it settles', { skip: skipTAgent }, () => {
  const now = Date.now();
  const a = engine();
  const b = engine();
  a.syncFromApp([record('bk_1', now, { title: 'old' }), record('bk_2', now)]);
  b.syncFromApp([record('bk_1', now + 5, { title: 'new' }), record('bk_3', now)]);
  b.syncFromApp([record('bk_3', now + 9, { deleted: true })]);
  assert.equal(b.importFromSync(a.exportForSync()), true);
  assert.equal(b.aheadOfSync(a.exportForSync()), true);
  a.importFromSync(b.exportForSync());
  assert.deepEqual(ids(a.exportForSync()), ['bk_1:new', 'bk_2:bk_2', 'bk_3:bk_3:deleted']);
  assert.deepEqual(a.exportForSync(), b.exportForSync());
  assert.equal(a.aheadOfSync(b.exportForSync()), false);
  assert.equal(b.importFromSync(a.exportForSync()), false, 'nothing loops');
  assert.equal(a.importFromSync(null), false);
  assert.equal(a.changes.length, 1, 'only the app\'s change calls the hook');
});

test('sync: old deletions are dropped, everything is kept, and only the part for older engines is capped', { skip: skipTAgent }, () => {
  const now = Date.now();
  const service = engine({ capBytes: 400 });
  const out = service.syncFromApp([record('bk_1', now), record('bk_2', now), record('bk_3', now), record('bk_old', 1, { deleted: true })]);
  assert.equal(out.records.length, 3);
  assert.equal(out.skipped, 0);
  assert.equal(service.exportForSync().records.length, 2);
  assert.equal(service.syncFromApp([record('bk_1', now + 1, { title: 'x' })]).records[0].title, 'x', 'a change of a held record always fits');
});

test('two folders moved into each other on two engines: nothing is hidden, and both engines pick the same repair', { skip: skipTAgent }, () => {
  const now = Date.now();
  const dir = (id, parentId, updatedAt) => ({ id, kind: 'folder', parentId, position: 1, title: id, addedAt: 1, updatedAt });
  const one = stores().bookmarks;
  const two = stores().bookmarks;
  one.merge([dir('bk_a', 'bk_b', now + 1), dir('bk_b', 'bar', now)]);
  one.merge([dir('bk_b', 'bk_a', now + 2)]);
  two.merge([dir('bk_b', 'bk_a', now + 2), dir('bk_a', 'bar', now)]);
  two.merge([dir('bk_a', 'bk_b', now + 1)]);
  for (const store of [one, two]) {
    assert.equal(store.get('bk_a').parentId, OTHER);
    assert.equal(store.get('bk_b').parentId, 'bk_a');
  }
});

async function listen(router) {
  const app = express();
  app.use('/api/browser-ext/bookmarks', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('the app syncs with its engine over the route with its pairing token; another token or a web page is refused', { skip: skipTAgent }, async t => {
  const service = engine();
  const { server, base } = await listen(createBrowserBookmarksRouter({ bridge: () => ({ isAppToken: token => token === 'tab_good' }), bookmarks: () => service }));
  t.after(() => server.close());
  const dataHome = tmp();
  fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify({ url: base }));
  const { bookmarks } = stores();
  bookmarks.add({ url: 'https://mine.test/', title: 'Mine', parentId: BAR });
  service.syncFromApp([record('bk_theirs', Date.now())]);
  const sync = createBookmarkSync({ store: bookmarks, fs, dataHome: () => dataHome, tokenStore: { load: () => ({ token: 'tab_good' }) } });
  assert.equal(await sync.sync(), 'ok');
  assert.deepEqual(bookmarks.all().map(item => item.title).sort(), ['Mine', 'bk_theirs']);
  assert.equal(service.exportForSync().records.length, 2);
  const changes = service.changes.length;
  assert.equal(await sync.sync(), 'ok');
  assert.equal(service.changes.length, changes, 'a second round changes nothing');
  const post = headers => fetch(`${base}/api/browser-ext/bookmarks`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"records":[]}' });
  assert.equal((await post({ authorization: 'Bearer tab_other' })).status, 401);
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ authorization: 'Bearer tab_good', origin: 'https://web.test' })).status, 403);
  assert.equal(await createBookmarkSync({ store: bookmarks, fs, dataHome: () => dataHome, tokenStore: { load: () => null } }).sync(), 'off');
});
