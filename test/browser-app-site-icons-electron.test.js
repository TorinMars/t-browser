// Starts the real T-Agent Browser (Electron, headless, a temporary profile) and checks the stored site icons: a visit stores the icon, the browser's
// pages and the History menu show it, a private visit stores and fetches nothing for the profile, the icon goes with the site's last history
// entry, and clearing all time removes what has no bookmark. "Site icons" in docs/design/browser-app-data.md. Part of `npm run test:electron`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (npm install)';
  return '';
}

async function until(read, ok, what, ms = 20000) {
  const end = Date.now() + ms;
  let value;
  while (Date.now() < end) {
    value = await read();
    if (ok(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url.split('?')[0] === '/icon.png') { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); res.end(PNG); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Icon page</title><link rel="icon" href="/icon.png"><p>page</p>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

test('a visit stores the site icon for the pages and the menu, a private visit does not, and it goes with the history unless bookmarked', { timeout: 180000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const { server, port } = await startServer();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-icons-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [APP],
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1' },
      timeout: 60000,
    });
    const ui = await uiWindow(app);
    await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.length > 0, 'the first tab');
    // Every address the profile's session is asked to fetch by the main process.
    await app.evaluate(({ session }) => {
      const profile = session.fromPartition('persist:tagent-browser');
      const fetch = profile.fetch.bind(profile);
      globalThis.__taFetched = [];
      profile.fetch = (address, options) => { globalThis.__taFetched.push(String(address)); return fetch(address, options); };
    });
    const fetched = () => app.evaluate(() => globalThis.__taFetched);
    const navigate = async (page, address) => {
      const { activeId } = await page.evaluate(() => window.tagentBrowser.tabs.list());
      await page.evaluate(([id, text]) => window.tagentBrowser.tabs.navigate(id, text), [activeId, address]);
    };
    const inPage = (address, expression) => app.evaluate(async ({ webContents }, [url, code]) => {
      const found = webContents.getAllWebContents().find(each => each.getURL().startsWith(url) && !each.isLoading());
      return found ? found.executeJavaScript(code) : null;
    }, [address, expression]);
    const normalHost = `127.0.0.1:${port}`;
    const privateHost = `localhost:${port}`;
    const stored = () => ui.evaluate(hosts => window.tagentBrowser.icons.get(hosts), [normalHost, privateHost]);

    // The private visit first: when its tab shows the icon, the event that would have stored it has passed.
    const before = new Set(app.windows());
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('newPrivateWindow').click());
    const secret = await until(async () => app.windows().find(each => !before.has(each) && /\/ui\/dist\/index\.html$/.test(each.url())) || null, Boolean, 'the private window');
    await secret.waitForLoadState('load');
    await until(() => secret.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.length > 0, 'the first private tab');
    await navigate(secret, `http://${privateHost}/page`);
    await secret.waitForSelector('.tab img[src^="data:image/"]');
    await (await app.browserWindow(secret)).evaluate(each => setImmediate(() => each.close()));
    await until(async () => secret.isClosed(), Boolean, 'the private window to close');

    await navigate(ui, `http://${normalHost}/page`);
    const icons = await until(stored, found => Boolean(found[normalHost]), 'the stored icon');
    assert.equal(icons[normalHost], `data:image/png;base64,${PNG.toString('base64')}`);
    assert.equal(icons[privateHost], undefined, 'nothing of the private visit');
    assert.deepEqual(await fetched(), [`http://${normalHost}/icon.png`], 'the profile session fetched only the normal one');

    // The History page's row, the menu and the New Tab tile show it.
    await navigate(ui, 'tagent-browser://history/');
    await until(() => inPage('tagent-browser://history', "document.querySelector('.visit img')?.getAttribute('src') || ''"), src => String(src).startsWith('data:image/png'), "the History row's icon");
    await until(() => app.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu().getMenuItemById('visitedPage0')?.icon)), Boolean, "the menu's icon");
    await navigate(ui, 'tagent-browser://newtab/');
    await until(() => inPage('tagent-browser://newtab', "document.querySelector('.tile img')?.getAttribute('src') || ''"), src => String(src).startsWith('data:image/png'), "the tile's icon");

    // Removing the site's history entry with the History page's own request removes its icon.
    await navigate(ui, 'tagent-browser://history/');
    await until(() => inPage('tagent-browser://history', "Boolean(document.querySelector('.visit'))"), Boolean, 'the History page');
    const removed = await inPage('tagent-browser://history', `window.tagentBrowser.history.query({}).then(({ entries }) =>
      Promise.all(entries.filter(entry => new URL(entry.url).host === '${normalHost}').map(entry => window.tagentBrowser.history.remove(entry.id))))`);
    assert.deepEqual(removed, [true], 'the one visit of the site');
    await until(stored, found => Object.keys(found).length === 0, 'the icon to go with the history entry');

    // A new visit stores it again: the visit is recorded before the page names its icon.
    await app.evaluate(({ webContents }) => {
      globalThis.__taEvents = [];
      for (const contents of webContents.getAllWebContents()) {
        for (const name of ['did-navigate', 'did-finish-load', 'page-favicon-updated']) {
          contents.on(name, (_event, value) => globalThis.__taEvents.push([contents.id, name, String(value ?? '').slice(0, 60), contents.getURL().slice(0, 60)]));
        }
      }
    });
    await navigate(ui, `http://${normalHost}/again`);
    // A failure says which step is missing: the page, its visit, its icon or the fetch.
    const state = async () => ({
      stored: Object.keys(await stored()),
      tabs: (await ui.evaluate(() => window.tagentBrowser.tabs.list())).tabs.map(({ url, title, favicon }) => ({ url, title, favicon: String(favicon).slice(0, 60) })),
      visits: (await ui.evaluate(() => window.tagentBrowser.history.query({}))).entries.map(entry => entry.url),
      fetched: await fetched(),
      events: await app.evaluate(() => globalThis.__taEvents),
    });
    await until(state, found => found.stored.includes(normalHost), 'the icon of the new visit');

    // Clearing all time: a bookmarked site keeps its icon, another loses it.
    await navigate(ui, 'tagent-browser://history/');
    await until(() => inPage('tagent-browser://history', "Boolean(window.tagentBrowser.clearData) && Boolean(document.querySelector('.visit'))"), Boolean, 'the History page');
    const clearAll = () => inPage('tagent-browser://history', "window.tagentBrowser.clearData({ range: 'all', history: true }).then(result => result.ok)");
    await ui.evaluate(address => window.tagentBrowser.bookmarks.add({ title: 'Kept', url: address }), `http://${normalHost}/page`);
    assert.equal(await clearAll(), true);
    assert.ok((await stored())[normalHost], 'bookmarked: kept');
    await ui.evaluate(address => window.tagentBrowser.bookmarks.state(address).then(({ id }) => window.tagentBrowser.bookmarks.remove(id)), `http://${normalHost}/page`);
    await until(stored, found => Object.keys(found).length === 0, 'the icon to go with the bookmark, as the history holds nothing');
  } finally {
    if (app) await app.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
