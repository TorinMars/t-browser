// Starts the real T-Agent Browser (Electron, headless, a temporary profile) and checks what a private window keeps and does not keep.
// "Private windows" in docs/design/browser-app-private.md. Part of `npm run test:electron`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
// Host names of their own, so that a search of the profile folder can tell the two visits apart (Chromium resolves *.localhost to this computer).
const PRIVATE_HOST = 'ta-private-marker.localhost';
const NORMAL_HOST = 'ta-normal-marker.localhost';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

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

// `requests` collects every request: its path and its headers.
function startServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const name = req.url.split('?')[0];
    requests.push({ name, headers: req.headers });
    if (name === '/icon.png') { res.writeHead(200, { 'content-type': 'image/png', 'set-cookie': 'icon=1; Path=/', 'cache-control': 'no-store' }); res.end(PIXEL); return; }
    if (name === '/file.bin') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="kept.bin"' }); res.end('kept'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Marked page</title><link rel="icon" href="/icon.png"><p>page</p>');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port })));
}

// The files under `dir` that contain `text`, as UTF-8 or UTF-16.
function filesWith(dir, text) {
  const found = [];
  const needles = [Buffer.from(text, 'utf8'), Buffer.from(text, 'utf16le')];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesWith(file, text));
    else if (entry.isFile() && needles.some(needle => fs.readFileSync(file).includes(needle))) found.push(file);
  }
  return found;
}

async function withApp(t, run) {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const served = await startServer();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-private-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-private-saved-'));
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
    await app.evaluate(({ app: electronApp }, dir) => electronApp.setPath('downloads', dir), downloads);
    const navigate = async (page, address) => {
      const { activeId } = await page.evaluate(() => window.tagentBrowser.tabs.list());
      await page.evaluate(([id, text]) => window.tagentBrowser.tabs.navigate(id, text), [activeId, address]);
    };
    // Runs `expression` in the loaded tab of a private window (or of a normal one) whose address starts with `address`; null while there is none.
    const inPage = (isPrivate, address, expression) => app.evaluate(async ({ webContents, session }, [wantPrivate, url, code]) => {
      const profile = session.fromPartition('persist:tagent-browser');
      const found = webContents.getAllWebContents().find(each => (wantPrivate ? each.session !== profile && each.session !== session.defaultSession : each.session === profile)
        && each.getURL().startsWith(url) && !each.isLoading());
      return found ? found.executeJavaScript(code) : null;
    }, [isPrivate, address, expression]);
    // File > New Private Window, and the UI page of the window it opens.
    const openPrivate = async () => {
      const before = new Set(app.windows());
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('newPrivateWindow').click());
      const page = await until(async () => app.windows().find(each => !before.has(each) && /\/ui\/dist\/index\.html$/.test(each.url())) || null, Boolean, 'the private window');
      await page.waitForLoadState('load');
      await until(() => page.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.length > 0, 'the first private tab');
      return page;
    };
    const closeWindow = async page => {
      const win = await app.browserWindow(page);
      await win.evaluate(each => setImmediate(() => each.close()));
      await until(async () => page.isClosed(), Boolean, 'the window to close');
    };
    await run({ app, ui, navigate, inPage, openPrivate, closeWindow, userData, downloads, ...served });
  } finally {
    if (app) await app.close().catch(() => {});
    served.server.closeAllConnections();
    served.server.close();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(downloads, { recursive: true, force: true });
  }
}

const cookiesOf = (app, partition) => app.evaluate(async ({ session }, name) => {
  const target = name ? session.fromPartition(name) : session.defaultSession;
  return (await target.cookies.get({})).map(cookie => `${cookie.name}=${cookie.value}`).sort();
}, partition);

test('a private window keeps its cookies to itself, leaves nothing in the profile, and is unknown to agent sessions', { timeout: 180000 }, async t => {
  await withApp(t, async ({ app, ui, navigate, inPage, openPrivate, closeWindow, port, requests }) => {
    const secret = `http://${PRIVATE_HOST}:${port}/page`;
    const plain = `http://${NORMAL_HOST}:${port}/page`;
    const first = await openPrivate();
    assert.equal(await first.evaluate(() => window.tagentBrowser.chrome.state().then(state => state.private)), true);
    await first.waitForSelector('#privateChip');
    await until(() => inPage(true, 'tagent-browser://newtab/', 'document.body.innerText'), text => String(text).includes('Private window'), 'the private New Tab page');

    await navigate(first, secret);
    await until(() => inPage(true, secret, 'document.title'), title => title === 'Marked page', 'the private page');
    await inPage(true, secret, "document.cookie = 'visit=private'; localStorage.setItem('visit', 'private'); true");
    // The tab's icon reaches the strip as data, fetched with the private session: its cookie is in neither of the other sessions.
    await first.waitForSelector('.tab img[src^="data:image/"]');
    assert.ok((await cookiesOf(app, 'tagent-private')).includes('icon=1'), 'the private session fetched the icon');
    assert.deepEqual(await cookiesOf(app, null), []);
    assert.deepEqual(await cookiesOf(app, 'persist:tagent-browser'), []);

    // A normal window on the same site sees none of it, and sends the same user agent.
    await navigate(ui, secret.replace('/page', '/other'));
    await until(() => inPage(false, secret.replace('/page', '/other'), 'document.title'), title => title === 'Marked page', 'the normal page');
    assert.equal(await inPage(false, secret.replace('/page', '/other'), "`${document.cookie}|${localStorage.getItem('visit')}`"), '|null');
    const agentOf = name => requests.find(request => request.name === name).headers['user-agent'];
    assert.equal(agentOf('/page'), agentOf('/other'));
    await navigate(ui, plain);
    await until(() => inPage(false, plain, 'document.title'), title => title === 'Marked page', 'the other normal page');

    // Agent sessions: the tab host lists the normal tab only.
    const listed = await app.evaluate(() => globalThis.__taTest.tabHost.tabs().map(tab => tab.url));
    assert.deepEqual(listed, [plain]);

    // A browser page asked for in the private window opens in the normal one.
    await navigate(first, 'tagent-browser://history/');
    await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.some(tab => tab.url.startsWith('tagent-browser://history')), 'History in the normal window');
    assert.equal((await first.evaluate(() => window.tagentBrowser.tabs.list())).tabs[0].url, secret);

    // The last private window closes: the next one starts clean.
    await closeWindow(first);
    await until(() => cookiesOf(app, 'tagent-private'), list => list.length === 0, 'the private cookies to go');
    const second = await openPrivate();
    await navigate(second, secret);
    await until(() => inPage(true, secret, 'document.title'), title => title === 'Marked page', 'the private page again');
    assert.equal(await inPage(true, secret, "`${document.cookie.includes('visit=')}|${localStorage.getItem('visit')}`"), 'false|null');
  });
});

test('nothing of a private visit is in any file of the profile, the session file and the history among them', { timeout: 150000 }, async t => {
  await withApp(t, async ({ app, ui, navigate, inPage, openPrivate, closeWindow, userData, port }) => {
    const secret = `http://${PRIVATE_HOST}:${port}/page`;
    const plain = `http://${NORMAL_HOST}:${port}/page`;
    const page = await openPrivate();
    await navigate(page, secret);
    await until(() => inPage(true, secret, 'document.title'), title => title === 'Marked page', 'the private page');
    await inPage(true, secret, "document.cookie = 'visit=private; max-age=3600'; localStorage.setItem('visit', 'private'); true");
    await page.waitForSelector('.tab img[src^="data:image/"]');
    await navigate(ui, plain);
    await until(() => inPage(false, plain, 'document.title'), title => title === 'Marked page', 'the normal page');
    // One run ends with the private window closed, and the app then quits and writes what it keeps.
    await closeWindow(page);
    await app.close();
    assert.deepEqual(filesWith(userData, 'ta-private-marker'), []);
    // The normal visit is found, so the search does see what was written.
    assert.ok(filesWith(userData, 'ta-normal-marker').length > 0);
  });
});

test('a download from a private window is kept on disk and never written to the list', { timeout: 150000 }, async t => {
  await withApp(t, async ({ app, navigate, openPrivate, closeWindow, userData, downloads, port }) => {
    const page = await openPrivate();
    await navigate(page, `http://${PRIVATE_HOST}:${port}/file.bin`);
    await until(async () => fs.readdirSync(downloads), names => names.includes('kept.bin') && fs.readFileSync(path.join(downloads, 'kept.bin'), 'utf8') === 'kept', 'the downloaded file');
    await closeWindow(page);
    await app.close();
    assert.ok(fs.existsSync(path.join(downloads, 'kept.bin')));
    assert.deepEqual(filesWith(userData, PRIVATE_HOST), []);
  });
});
