// Starts the real T-Agent Browser (Electron, headless, a temporary profile) and checks that pages work as they do in Chrome: the user agent.
// "User agent" in docs/design/browser-app-shell.md. Part of `npm run test:electron`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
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
