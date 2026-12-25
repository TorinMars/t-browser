// T-Agent Browser: the stored site icons without Electron: the store, the rules of fetching, which pages count, the request of the pages, clearing,
// and where the main process puts an icon into what it hands on. "Site icons" in docs/design/browser-app-data.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSiteIcons, createIconCollector, iconType, hostKey, MAX_ICON, MAX_HOSTS, FRESH_MS, RETRY_MS } = require('../main/site-icons');
const { createDataApi, iconPage } = require('../main/data-host');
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

function stores() {
  const bookmarks = createBookmarkStore({ dir: tmp(), fs });
  const history = createHistory({ file: ':memory:' });
  const { store } = setup();
  bookmarks.add({ title: 'Kept', url: 'https://kept.test/page' });
  const folder = bookmarks.addFolder({ title: 'F' });
  bookmarks.add({ title: 'Inside', url: 'http://inside.test:8080/', parentId: folder.id });
  for (const host of ['kept.test', 'inside.test:8080', 'other.test']) store.put(host, icon());
  return { bookmarks, history, icons: store };
}
const left = icons => Object.keys(icons.getMany(['kept.test', 'inside.test:8080', 'other.test'])).sort();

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

test('clearing all time removes the icons of sites without a bookmark; other ranges and one entry keep them', async () => {
  for (const viaDialog of [false, true]) {
    const { bookmarks, history, icons } = stores();
    const api = createDataApi({ bookmarks, history, downloads: {}, control: {}, icons });
    const session = {};
    const clearIcons = () => icons.keepOnly(bookmarks.all().filter(record => record.kind === 'bookmark').map(record => hostKey(record.url)));
    const clear = async range => (viaDialog ? clearBrowsingData({ range, history: true }, { history, downloads: {}, session, clearIcons }) : api[DATA_CHANNELS.historyClear](range));
    history.addVisit('https://other.test/');
    api[DATA_CHANNELS.historyRemove](history.query().entries[0].id);
    for (const range of ['hour', 'day', 'week', 'month', 'nonsense']) await clear(range);
    assert.equal(left(icons).length, 3, 'kept');
    if (viaDialog) {
      await clearBrowsingData({ range: 'all', history: false }, { history, downloads: {}, session, clearIcons });
      assert.equal(left(icons).length, 3, 'history not ticked');
    }
    await clear('all');
    assert.deepEqual(left(icons), ['inside.test:8080', 'kept.test']);
  }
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
