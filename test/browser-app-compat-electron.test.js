// Starts the real T-Agent Browser (Electron, headless, a temporary profile) and checks that pages work as they do in Chrome: the user agent, PDF files and local files.
// "User agent" in docs/design/browser-app-shell.md. Part of `npm run test:electron`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (npm install)';
  return '';
}

async function until(read, ok, what, ms = 15000) {
  const end = Date.now() + ms;
  let value;
  while (Date.now() < end) {
    value = await read();
    if (ok(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

// A one-page PDF, made here with a correct cross-reference table.
function tinyPdf() {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>'];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => { const at = text.length; text += `${index + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const table = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  text += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(text, 'latin1');
}

// A local test server: `pages` maps a path to { type, body }; `seen` collects the request headers by path.
function startServer(pages) {
  const seen = {};
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const name = req.url.split('?')[0];
      seen[name] = req.headers;
      const page = pages[name];
      if (!page) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': page.type || 'text/html; charset=utf-8' });
      res.end(page.body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function withApp(t, pages, run) {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const served = await startServer(pages);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-compat-'));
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
    // Loads an address in the active tab, as the person typing it does.
    const open = async address => {
      const { activeId } = await ui.evaluate(() => window.tagentBrowser.tabs.list());
      await ui.evaluate(([id, text]) => window.tagentBrowser.tabs.navigate(id, text), [activeId, address]);
      return activeId;
    };
    // Runs `expression` in the tab's page whose address starts with `address`; null while there is none.
    const inPage = (address, expression) => app.evaluate(async ({ webContents }, [url, code]) => {
      const found = webContents.getAllWebContents().find(each => each.getURL().startsWith(url) && !each.isLoading());
      return found ? found.executeJavaScript(code) : null;
    }, [address, expression]);
    await run({ app, ui, open, inPage, userData, ...served });
  } finally {
    if (app) await app.close().catch(() => {});
    served.server.closeAllConnections();
    served.server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

test("a page sees Chrome's user agent, in the request and in navigator.userAgent", { timeout: 120000 }, async t => {
  await withApp(t, { '/ua.html': { body: '<!doctype html><title>UA</title>' }, '/own': { body: 'ok' } }, async ({ app, open, inPage, base, seen }) => {
    await open(`${base}/ua.html`);
    const inNavigator = await until(() => inPage(`${base}/ua.html`, 'navigator.userAgent'), Boolean, 'the page');
    const header = seen['/ua.html']['user-agent'];
    assert.match(header, /^Mozilla\/5\.0 \(.*\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/[\d.]+ Safari\/537\.36$/);
    assert.doesNotMatch(header, /Electron|T-Agent|tagent|t-agent/i);
    assert.equal(inNavigator, header);
    // The app's own requests through a session of its own (the search suggestions) send the same.
    await app.evaluate(({ session }, url) => session.fromPartition('tagent-test-own').fetch(url).then(answer => answer.text()), `${base}/own`);
    assert.equal(seen['/own']['user-agent'], header);
  });
});

// The frames of the tab that shows `address`, as addresses: Chromium's PDF viewer is a frame of its own extension inside the page.
const frameUrls = (app, address) => app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
  .filter(each => each.getURL().startsWith(url))
  .flatMap(each => each.mainFrame.framesInSubtree.map(frame => frame.url)), address);
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

test('a PDF opens in the tab, without a download, and Save Page As saves the file itself', { timeout: 120000 }, async t => {
  const pdf = tinyPdf();
  await withApp(t, { '/doc.pdf': { type: 'application/pdf', body: pdf } }, async ({ app, ui, open, base, userData }) => {
    const downloads = path.join(userData, 'saved');
    fs.mkdirSync(downloads);
    await app.evaluate(({ app: electronApp, session }, dir) => {
      electronApp.setPath('downloads', dir);
      globalThis.__taDownloads = [];
      session.fromPartition('persist:tagent-browser').on('will-download', (_event, item) => globalThis.__taDownloads.push(item.getURL()));
    }, downloads);
    const id = await open(`${base}/doc.pdf`);
    await until(() => frameUrls(app, `${base}/doc.pdf`), urls => urls.some(url => url.startsWith(PDF_VIEWER)), 'the PDF viewer', 30000);
    assert.deepEqual(await app.evaluate(() => globalThis.__taDownloads), [], 'the PDF was not downloaded');
    const list = await ui.evaluate(() => window.tagentBrowser.tabs.list());
    assert.equal(list.tabs.find(tab => tab.id === id).url, `${base}/doc.pdf`);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('savePage').click());
    const saved = await until(() => fs.readdirSync(downloads).filter(name => name.endsWith('.pdf')), names => names.length === 1 && fs.statSync(path.join(downloads, names[0])).size === pdf.length, 'the saved PDF', 30000);
    assert.ok(fs.readFileSync(path.join(downloads, saved[0])).equals(pdf));
  });
});

test('a local file opens through File > Open File, stays out of the agent sessions\' tabs, and a web page cannot reach it', { timeout: 150000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-file-'));
  const file = path.join(dir, 'report.html');
  fs.writeFileSync(file, '<!doctype html><title>Local report</title><a id="next" href="other.html">next</a>');
  fs.writeFileSync(path.join(dir, 'other.html'), '<!doctype html><title>Other local page</title>');
  const address = pathToFileURL(fs.realpathSync(file)).href;
  try {
    await withApp(t, { '/a.html': { body: '<!doctype html><title>Web page</title>' }, '/b.html': { body: '<!doctype html><title>Second web page</title>' } }, async ({ app, ui, open, inPage, base }) => {
      await open(`${base}/a.html`);
      await until(() => inPage(`${base}/a.html`, 'document.title'), title => title === 'Web page', 'the web page');
      await app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] }); }, fs.realpathSync(file));
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('openFile').click());
      const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
      const opened = await until(list, state => state.tabs.some(tab => tab.title === 'Local report'), 'the local file');
      const local = opened.tabs.find(tab => tab.title === 'Local report');
      assert.equal(local.url, address);
      assert.equal(opened.activeId, local.id);
      await until(() => ui.locator('[data-lock="file"]').count(), count => count === 1, 'the File chip');
      // A test run has no window focus to move: the field, focused since the blank first tab, is left so it shows the tab's address.
      await ui.locator('#address').blur();
      await until(() => ui.locator('#address').inputValue(), value => value === fs.realpathSync(file), 'the path in the address field');
      const seen = () => app.evaluate(() => globalThis.__taTest.tabHost.tabs().map(tab => tab.url));
      assert.deepEqual(await seen(), [`${base}/a.html`]);

      // A link to another local file works in that tab.
      // (inPage answers null while the page still loads: asked until the click is made.)
      await until(() => inPage(address, 'document.getElementById("next").click(), true'), Boolean, 'the click on the link');
      await until(list, state => state.tabs.some(tab => tab.title === 'Other local page'), 'the second local file');
      assert.deepEqual(await seen(), [`${base}/a.html`]);

      // The tab that opened a file stays the person's while it shows a web page; Back there still shows the file.
      assert.equal((await list()).activeId, local.id);
      await open(`${base}/b.html`);
      await until(list, state => state.tabs.some(tab => tab.id === local.id && tab.title === 'Second web page'), 'the web page in the local tab');
      assert.deepEqual(await seen(), [`${base}/a.html`]);
      assert.equal(await app.evaluate((_electron, id) => globalThis.__taTest.tabHost.tab(id), local.id), null);
      await ui.evaluate(id => window.tagentBrowser.tabs.back(id), local.id);
      await until(list, state => state.tabs.some(tab => tab.id === local.id && tab.title === 'Other local page'), 'the local file again');
      assert.deepEqual(await seen(), [`${base}/a.html`]);

      // The web page cannot send its tab, or a new one, to the file.
      const web = opened.tabs.find(tab => tab.url === `${base}/a.html`);
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), web.id);
      await until(() => inPage(`${base}/a.html`, `location.href = ${JSON.stringify(address)}; window.open(${JSON.stringify(address)}); 'asked'`), Boolean, 'the web page asking');
      await new Promise(resolve => setTimeout(resolve, 1000));
      const after = await list();
      assert.equal(after.tabs.length, opened.tabs.length);
      assert.equal(after.tabs.find(tab => tab.id === web.id).url, `${base}/a.html`);

      // A file that is not there says so.
      const missing = `${fs.realpathSync(dir)}/missing.html`;
      await open(missing);
      await until(() => inPage(pathToFileURL(missing).href, 'document.body.textContent'), text => String(text).includes('cannot be found'), 'the error page');
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('History: a visited page is in Recently Visited, and Clear Browsing Data opens its dialog', { timeout: 120000 }, async t => {
  await withApp(t, { '/seen.html': { body: '<!doctype html><title>Seen page</title>' } }, async ({ app, ui, open, base }) => {
    await open(`${base}/seen.html`);
    const labels = () => app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu().getMenuItemById('recentlyVisited');
      return item.submenu ? item.submenu.items.map(each => each.label) : [];
    });
    await until(labels, list => list.includes('Seen page'), 'the visited page in the menu');
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('clearBrowsingData').click());
    await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.some(tab => tab.url === 'tagent-browser://history/?clear=1'), 'the history page');
    await until(() => app.evaluate(async ({ webContents }) => {
      const page = webContents.getAllWebContents().find(each => each.getURL().startsWith('tagent-browser://history/'));
      return page ? page.executeJavaScript('Boolean(document.querySelector(\'[role="dialog"]\'))') : false;
    }), Boolean, 'its dialog');
  });
});
