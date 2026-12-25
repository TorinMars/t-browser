// T-Agent Browser: the stored site icons without Electron: the store, the rules of fetching, which pages count, the request of the pages, clearing,
// and where the main process puts an icon into what it hands on. "Site icons" in docs/design/browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSiteIcons, createIconCollector, iconType, hostKey, MAX_ICON, MAX_HOSTS, FRESH_MS, RETRY_MS } = require('../main/site-icons');
const { createDataApi, keepSiteIcons, iconPage, createTabIcons } = require('../main/data-host');
const { createBookmarkStore } = require('../main/bookmarks');
const { createHistory } = require('../main/history');
const { clearBrowsingData } = require('../main/clear-data');
const { closedRows } = require('../main/tab-search');
const { buildTemplate, flattenTemplate, toElectronItems, menuIcon } = require('../main/menu');
const { DATA_CHANNELS } = require('../main/ipc-surface');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const icon = (data = PNG, source = 'https://a.test/i.png') => ({ mime: 'image/png', data, source });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ta-icons-'));
function setup({ maxHosts } = {}) {
  const clock = { value: 1000 };
  const changes = [];
  const store = createSiteIcons({ file: ':memory:', now: () => clock.value, maxHosts, onChange: () => changes.push(1) });
  return { store, clock, changes };
}

test('the key is the host with its port, in lower case', () => {
  assert.equal(hostKey('https://WWW.Acme.test:8443/x?y'), 'www.acme.test:8443');
  assert.equal(hostKey('http://acme.test:80/'), 'acme.test');
  for (const bad of ['tagent-browser://history/', 'file:///tmp/a.html', 'data:text/plain,x', 'nonsense', '']) assert.equal(hostKey(bad), '', bad);
});

test('the store keeps one icon per host, the last one wins, and it holds the limits', () => {
  const { store, clock, changes } = setup({ maxHosts: 3 });
  assert.equal(MAX_HOSTS, 3000);
  assert.equal(MAX_ICON, 100 * 1024);
  assert.equal(store.put('a.test', icon()), true);
  clock.value += 1;
  assert.equal(store.put('a.test', icon(Buffer.from([1, 2, 3]), 'https://a.test/new')), true);
  assert.deepEqual(store.get('a.test'), { mime: 'image/png', data: Buffer.from([1, 2, 3]), source: 'https://a.test/new', updated: 1001 });
  assert.equal(store.put('big.test', icon(Buffer.alloc(MAX_ICON + 1))), false);
  assert.equal(store.put('full.test', icon(Buffer.alloc(MAX_ICON))), true);
  for (const host of ['c.test', 'd.test']) { clock.value += 1; store.put(host, icon()); }
  assert.deepEqual(Object.keys(store.getMany(['a.test', 'full.test', 'c.test', 'd.test', 'none.test'])).sort(), ['c.test', 'd.test', 'full.test'], 'the one updated longest ago went');
  assert.equal(store.forUrl('https://c.test/page'), `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(store.forUrl('https://none.test/'), null);
  assert.ok(changes.length >= 4);
  assert.equal(store.remove(['c.test', 'none.test']), 1);
  assert.equal(store.get('c.test'), null);
  assert.equal(store.keepOnly(['d.test', 'gone.test']), 1);
  assert.deepEqual(Object.keys(store.getMany(['full.test', 'd.test'])), ['d.test']);
  store.close();
  assert.equal(store.get('d.test'), null);
});

test('a file that cannot be opened turns the icons off', async () => {
  const error = console.error;
  console.error = () => {};
  let store;
  try { store = createSiteIcons({ file: path.join(tmp(), 'no', 'such', 'folder.sqlite') }); } finally { console.error = error; }
  assert.equal(store.ready(), false);
  assert.equal(store.put('a.test', icon()), false);
  assert.equal(store.get('a.test'), null);
  assert.deepEqual(store.getMany(['a.test']), {});
  assert.equal(store.keepOnly([]), 0);
  store.close();
  const collect = createIconCollector({ store, fetch: () => assert.fail('nothing is fetched') });
  assert.equal(await collect('https://a.test/', ['https://a.test/i.png']), false);
});

test('each kind is recognised from its bytes; SVG needs the header and the tag', () => {
  const bytes = (...values) => Buffer.from([...values, 0, 0, 0, 0]);
  assert.equal(iconType(PNG, 'text/plain'), 'image/png');
  assert.equal(iconType(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(iconType(Buffer.from('GIF89a..')), 'image/gif');
  assert.equal(iconType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(iconType(bytes(0, 0, 1, 0)), 'image/x-icon');
  assert.equal(iconType(Buffer.from('BM......')), 'image/bmp');
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(iconType(svg, 'image/svg+xml; charset=utf-8'), 'image/svg+xml');
  assert.equal(iconType(svg, 'text/html'), null);
  assert.equal(iconType(Buffer.from('<html></html>'), 'image/svg+xml'), null);
  assert.equal(iconType(Buffer.from('<!doctype html>'), 'image/png'), null, 'the header alone is not believed');
});

// A fetch that answers `body` and counts.
function server(answers) {
  const asked = [];
  const fetch = async (address, options) => {
    asked.push({ address, options });
    const answer = answers[address] || { status: 404, body: '' };
    if (answer instanceof Error) throw answer;
    return new Response(answer.body, { status: answer.status || 200, headers: answer.headers || {} });
  };
  return { fetch, asked };
}

test('the collector fetches without credentials, keeps what the bytes say, and drops the rest', async () => {
  const { store, clock } = setup();
  const { fetch, asked } = server({
    'https://a.test/i.png': { body: PNG, headers: { 'content-type': 'text/plain' } },
    'https://b.test/i': { body: '<html>', headers: { 'content-type': 'image/png' } },
    'https://c.test/i': { body: Buffer.concat([PNG, Buffer.alloc(MAX_ICON)]) },
    'https://d.test/i': { status: 204, body: null },
    'https://e.test/i': new Error('no network'),
  });
  const collect = createIconCollector({ store, fetch, now: () => clock.value });
  assert.equal(await collect('https://a.test/page', ['ftp://a.test/x', 'https://a.test/i.png', 'https://a.test/second']), true);
  assert.equal(asked[0].address, 'https://a.test/i.png', 'the first entry that is http, https or data');
  assert.equal(asked[0].options.credentials, 'omit');
  assert.equal(asked[0].options.redirect, 'follow');
  assert.ok(asked[0].options.signal instanceof AbortSignal);
  assert.equal(store.get('a.test').mime, 'image/png');
  for (const host of ['b', 'c', 'd', 'e']) {
    assert.equal(await collect(`https://${host}.test/`, [`https://${host}.test/i`]), false, host);
    assert.equal(store.get(`${host}.test`), null, host);
  }
});

test('a body over the limit is not read to its end', async () => {
  const { store } = setup();
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(64 * 1024)); }, cancel() { cancelled = true; } });
  const collect = createIconCollector({ store, fetch: async () => new Response(body) });
  assert.equal(await collect('https://a.test/', ['https://a.test/i']), false);
  assert.equal(cancelled, true);
  assert.ok(pulled <= 4, `pulled ${pulled} times`);
});

test('an icon written into the page is decoded without a request', async () => {
  const { store } = setup();
  const collect = createIconCollector({ store, fetch: () => assert.fail('nothing is fetched') });
  assert.equal(await collect('https://a.test/', [`data:image/png;base64,${PNG.toString('base64')}`]), true);
  assert.deepEqual(store.get('a.test').data, PNG);
  assert.match(store.get('a.test').source, /^data:[0-9a-f]{64}$/);
  assert.equal(await collect('https://b.test/', ['data:image/svg+xml,%3Csvg%20xmlns%3D%22x%22%2F%3E']), true);
  assert.equal(store.get('b.test').mime, 'image/svg+xml');
  assert.equal(await collect('https://c.test/', ['data:image/png,%E0%A4%A']), false);
});

test('the same address is not fetched again for 7 days, and a host is tried at most once in 10 minutes, also after a failure', async () => {
  const { store, clock } = setup();
  const { fetch, asked } = server({ 'https://a.test/1': { body: PNG }, 'https://a.test/2': { body: PNG } });
  const collect = createIconCollector({ store, fetch, now: () => clock.value });
  await collect('https://a.test/', ['https://a.test/1']);
  clock.value += RETRY_MS + 1;
  assert.equal(await collect('https://a.test/', ['https://a.test/1']), false, 'fresh');
  assert.equal(await collect('https://a.test/', ['https://a.test/2']), true, 'another address');
  assert.equal(await collect('https://a.test/', ['https://a.test/1']), false, 'within 10 minutes');
  assert.equal(asked.length, 2);
  clock.value += FRESH_MS;
  assert.equal(await collect('https://a.test/', ['https://a.test/2']), true, 'older than 7 days');
  assert.equal(asked.length, 3);
  assert.equal(await collect('https://f.test/', ['https://f.test/missing']), false);
  clock.value += RETRY_MS - 1;
  await collect('https://f.test/', ['https://f.test/missing']);
  assert.equal(asked.length, 4, 'the failure counts as a try');
  clock.value += 2;
  await collect('https://f.test/', ['https://f.test/missing']);
  assert.equal(asked.length, 5);
});

test('nothing is fetched for a page the history does not record, and an answer on its way during a clean-up is not written', async () => {
  const { store } = setup();
  let answer;
  const asked = [];
  const collect = createIconCollector({ store, fetch: address => { asked.push(address); return new Promise(resolve => { answer = resolve; }); } });
  for (const page of ['tagent-browser://history/', 'file:///tmp/a.html', 'about:blank', `https://a.test/${'x'.repeat(3000)}`]) {
    assert.equal(await collect(page, ['https://a.test/i']), false, page.slice(0, 40));
  }
  assert.equal(await collect('https://a.test/', []), false);
  assert.deepEqual(asked, []);
  const waiting = collect('https://a.test/', ['https://a.test/i']);
  store.keepOnly([]);
  answer(new Response(PNG));
  assert.equal(await waiting, false);
  assert.equal(store.get('a.test'), null);
});

test('only a tab of a normal window that shows a recorded web page has its icon kept', () => {
  const contents = (url, extra = {}) => ({ getURL: () => url, ...extra });
  const tab = contents('https://a.test/x');
  const browser = (owned, isPrivate = false) => ({ isPrivateTab: () => isPrivate, allShells: () => [{ tabs: { ownsContents: each => owned.includes(each) } }] });
  assert.equal(iconPage(browser([tab]), tab), 'https://a.test/x');
  assert.equal(iconPage(browser([tab], true), tab), '', 'a private tab, even if it were listed');
  assert.equal(iconPage(browser([]), tab), '', 'no tab of a window');
  for (const bad of [contents('https://a.test/', { taErrorPage: true }), contents('https://a.test/', { taLocal: true }), contents('file:///a.html'), contents('tagent-browser://newtab/')]) {
    assert.equal(iconPage(browser([bad]), bad), '', bad.getURL());
  }
});

// The three stores wired as data-host.js wires them: a removal from the history or of a bookmark drops the icons nothing holds any more.
function stores({ now = Date.now } = {}) {
  let history = null;
  let icons = null;
  const drop = () => keepSiteIcons(icons, bookmarks, history);
  const bookmarks = createBookmarkStore({ dir: tmp(), fs, onRemove: drop });
  history = createHistory({ file: ':memory:', now, onRemove: drop });
  icons = setup().store;
  bookmarks.add({ title: 'Kept', url: 'https://kept.test/page' });
  const folder = bookmarks.addFolder({ title: 'F' });
  bookmarks.add({ title: 'Inside', url: 'http://inside.test:8080/', parentId: folder.id });
  for (const host of ['kept.test', 'inside.test:8080', 'other.test']) icons.put(host, icon());
  return { bookmarks, history, icons, folder };
}
const left = icons => Object.keys(icons.getMany(['kept.test', 'inside.test:8080', 'other.test', 'old.test', 'new.test'])).sort();
const BOOKMARKED = ['inside.test:8080', 'kept.test'];

test('the request answers data addresses for the stored hosts, and checks the list', () => {
  const { bookmarks, history, icons } = stores();
  const api = createDataApi({ bookmarks, history, downloads: {}, control: {}, icons });
  const get = api[DATA_CHANNELS.siteIcons];
  assert.deepEqual(get(['kept.test', 'none.test', 5, null, '', 'x'.repeat(256), '__proto__', 'constructor']), { 'kept.test': `data:image/png;base64,${PNG.toString('base64')}` });
  for (const bad of [undefined, null, 'kept.test', { length: 1 }, 5]) assert.deepEqual(get(bad), {});
  const many = Array.from({ length: 200 }, (_, n) => `h${n}.test`);
  assert.deepEqual(get([...many, 'kept.test']), {}, 'the 201st host is not looked at');
  assert.deepEqual(createDataApi({ bookmarks, history, downloads: {}, control: {} })[DATA_CHANNELS.siteIcons](['kept.test']), {});
});

test('removing the only history entry of a host removes its icon, one of two keeps it, and a bookmarked host keeps it', () => {
  const { bookmarks, history, icons } = stores();
  const api = createDataApi({ bookmarks, history, downloads: {}, control: {}, icons });
  const remove = url => api[DATA_CHANNELS.historyRemove](history.query().entries.find(entry => entry.url === url).id);
  history.addVisit('https://other.test/one', '', 1000);
  history.addVisit('https://OTHER.test/two', '', 2000);
  history.addVisit('https://kept.test/page', '', 3000);
  remove('https://other.test/one');
  assert.deepEqual(left(icons), ['inside.test:8080', 'kept.test', 'other.test'], 'one entry of the host is left');
  remove('https://kept.test/page');
  assert.deepEqual(left(icons), ['inside.test:8080', 'kept.test', 'other.test']);
  remove('https://OTHER.test/two');
  assert.deepEqual(left(icons), BOOKMARKED);
  icons.put('other.test', icon());
  history.addVisit('https://other.test/three');
  assert.equal(history.removeUrl('https://other.test/three'), 1);
  assert.deepEqual(left(icons), BOOKMARKED, 'removeUrl too');
});

test('clearing a range removes the icons of the hosts it emptied, and all time all without a bookmark, in the page and in the dialog', async () => {
  const HOUR = 60 * 60 * 1000;
  const now = 100 * 24 * HOUR;
  const ago = { hour: HOUR / 2, day: 5 * HOUR, week: 3 * 24 * HOUR, month: 20 * 24 * HOUR };
  for (const viaDialog of [false, true]) {
    for (const range of ['hour', 'day', 'week', 'month', 'all']) {
      const { bookmarks, history, icons } = stores({ now: () => now });
      const api = createDataApi({ bookmarks, history, downloads: {}, control: {}, icons });
      const clear = async value => (viaDialog ? clearBrowsingData({ range: value, history: true }, { history, downloads: {}, session: {} }) : api[DATA_CHANNELS.historyClear](value));
      icons.put('new.test', icon());
      icons.put('old.test', icon());
      const at = now - (ago[range] || HOUR);
      history.addVisit('https://new.test/', '', at);
      history.addVisit('https://kept.test/', '', at);
      history.addVisit('https://old.test/', '', at);
      history.addVisit('https://old.test/before', '', now - 50 * 24 * HOUR);
      const all = ['inside.test:8080', 'kept.test', 'new.test', 'old.test', 'other.test'];
      await clear('nonsense');
      if (viaDialog) await clearBrowsingData({ range, history: false }, { history, downloads: {}, session: {} });
      assert.deepEqual(left(icons), all, 'nothing removed');
      await clear(range);
      // other.test never had an entry: the first removal takes it.
      assert.deepEqual(left(icons), range === 'all' ? BOOKMARKED : [...BOOKMARKED, 'old.test'], `${range} ${viaDialog}`);
    }
  }
});

test('clearing all time of an empty history still removes the icons without a bookmark; a range that removes nothing does not', () => {
  const { history, icons } = stores();
  history.clear('hour');
  assert.equal(left(icons).length, 3);
  history.clear('all');
  assert.deepEqual(left(icons), BOOKMARKED);
});

test('a deleted bookmark takes the icon with it when neither the history nor another bookmark holds the host, also after a merge', () => {
  const { bookmarks, history, icons, folder } = stores();
  history.addVisit('https://kept.test/');
  bookmarks.remove(bookmarks.findByUrl('https://kept.test/page').id);
  assert.ok(icons.get('kept.test'), 'the history holds it');
  const second = bookmarks.add({ title: 'Twice', url: 'http://inside.test:8080/other' });
  bookmarks.remove(folder.id);
  assert.ok(icons.get('inside.test:8080'), 'another bookmark holds it');
  const record = bookmarks.exportRecords().find(each => each.id === second.id);
  bookmarks.merge([{ ...record, deleted: true, updatedAt: record.updatedAt + 1 }]);
  assert.equal(icons.get('inside.test:8080'), null);
});

test('the collecting stores nothing for a host without a history entry, and an answer on its way during a removal is not written', async () => {
  const { history, icons } = stores();
  icons.remove(['other.test']);
  let answer;
  const asked = [];
  const collect = createIconCollector({ store: icons, visited: host => history.hasHost(host), fetch: address => { asked.push(address); return new Promise(resolve => { answer = resolve; }); } });
  history.addVisit('https://elsewhere.test/?back=other.test');
  assert.equal(await collect('https://other.test/', ['https://other.test/i']), false, 'no entry');
  assert.equal(await collect('https://other.test/', [`data:image/png;base64,${PNG.toString('base64')}`]), false);
  assert.deepEqual(asked, []);
  history.addVisit('https://other.test/a');
  history.addVisit('https://other.test/b');
  const entry = url => history.query().entries.find(each => each.url === url).id;
  // One of two entries goes while the answer is on its way: dropped as well (the clean-up counts, not the host).
  let waiting = collect('https://other.test/a', ['https://other.test/i']);
  history.removeVisit(entry('https://other.test/a'));
  answer(new Response(PNG));
  assert.equal(await waiting, false);
  // The last one goes.
  waiting = collect('https://other.test/b', ['https://other.test/i']);
  history.removeVisit(entry('https://other.test/b'));
  answer(new Response(PNG));
  assert.equal(await waiting, false);
  assert.equal(icons.get('other.test'), null);
  history.addVisit('https://other.test/c');
  waiting = collect('https://other.test/c', ['https://other.test/i']);
  answer(new Response(PNG));
  assert.equal(await waiting, true);
});

test('a page that loads without a new icon event is collected with the list its tab named last, for the same host only', () => {
  let url = 'https://a.test/page';
  const tab = { id: 1, getURL: () => url };
  const browser = { isPrivateTab: () => false, allShells: () => [{ tabs: { ownsContents: each => each === tab } }] };
  const collected = [];
  const icons = createTabIcons({ browser, collect: async (...args) => { collected.push(args); } });
  icons.loaded(tab);
  assert.deepEqual(collected, [], 'nothing named yet');
  icons.named(tab, ['https://a.test/i.png']);
  url = 'https://a.test/again';
  icons.loaded(tab);
  assert.deepEqual(collected, [['https://a.test/page', ['https://a.test/i.png']], ['https://a.test/again', ['https://a.test/i.png']]]);
  url = 'https://b.test/';
  icons.loaded(tab);
  url = 'https://a.test:8443/';
  icons.loaded(tab);
  url = 'tagent-browser://history/';
  icons.loaded(tab);
  url = 'https://a.test/';
  tab.taErrorPage = true;
  icons.loaded(tab);
  assert.equal(collected.length, 2, 'another host, another port, the browser\'s own page, an error page');
  delete tab.taErrorPage;
  icons.forget(tab);
  icons.loaded(tab);
  assert.equal(collected.length, 2, 'forgotten with the tab');
});

test('a page load with nothing to do reads the stored icon only: no look into the history and no fetch', async () => {
  const { store, clock } = setup();
  const { fetch, asked } = server({ 'https://a.test/i': { body: PNG } });
  const looked = [];
  const collect = createIconCollector({ store, fetch, now: () => clock.value, visited: host => { looked.push(host); return true; } });
  assert.equal(await collect('https://a.test/', ['https://a.test/i']), true);
  looked.length = 0;
  assert.equal(await collect('https://a.test/again', ['https://a.test/i']), false, 'stored and fresh');
  assert.equal(await collect('https://f.test/', ['https://f.test/missing']), false);
  looked.length = 0;
  assert.equal(await collect('https://f.test/', ['https://f.test/missing']), false, 'tried within 10 minutes');
  assert.deepEqual(looked, []);
  assert.equal(asked.length, 2);
});

test('recently closed rows and the History menu carry the stored icon', () => {
  const rows = closedRows([{ key: 1, url: 'https://a.test/', title: 'A', closedAt: 2 }, { key: 2, url: 'https://b.test/', title: 'B', closedAt: 1 }],
    url => (url === 'https://a.test/' ? 'data:image/png;base64,AA==' : null));
  assert.equal(rows[0].icon, 'data:image/png;base64,AA==');
  assert.equal('icon' in rows[1], false);
  const picture = { picture: true };
  const template = buildTemplate({ closedTabs: [{ url: 'https://a.test/', title: 'A', icon: picture }, { url: 'https://b.test/', title: 'B' }], visited: [{ url: 'https://a.test/', title: 'A', icon: picture }] });
  const items = flattenTemplate(toElectronItems(template, () => {}));
  assert.equal(items.find(item => item.id === 'closedTab0').icon, picture);
  assert.equal('icon' in items.find(item => item.id === 'closedTab1'), false);
  assert.equal(items.find(item => item.id === 'visitedPage0').icon, picture);
});

test('a menu picture is 16 px wide, and a kind nativeImage cannot read gives none', () => {
  const made = [];
  const nativeImage = { createFromBuffer: (data, options) => { made.push(options); return { isEmpty: () => data.length === 0, getSize: () => ({ width: 32, height: 32 }) }; } };
  assert.ok(menuIcon(nativeImage, PNG));
  assert.deepEqual(made.at(-1), { scaleFactor: 2 });
  assert.equal(menuIcon(nativeImage, Buffer.alloc(0)), null);
});

test('the pages ask for each host once, in groups of at most 200', async () => {
  const { siteHost, iconHostGroups, iconFor } = await import('../ui/model.mjs');
  assert.equal(siteHost('https://A.test:8443/x'), 'a.test:8443');
  assert.deepEqual(iconHostGroups(['https://b.test/1', 'https://a.test/', 'https://b.test/2', 'tagent-browser://history/', '', undefined]), [['a.test', 'b.test']]);
  assert.deepEqual(iconHostGroups([]), []);
  assert.deepEqual(iconHostGroups(Array.from({ length: 450 }, (_, n) => `https://h${n}.test/`)).map(group => group.length), [200, 200, 50]);
  assert.equal(iconFor({ 'a.test': 'data:x' }, 'https://a.test/y'), 'data:x');
  assert.equal(iconFor({}, 'http://constructor/'), null);
});

test('both preloads expose the icons group to their pages', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'main', name), 'utf8');
  assert.match(read('preload.js'), /^ {2}icons,$/m);
  assert.match(read('internal-preload.js'), /^ {4}icons: Object\.freeze\(\{$/m);
});
