// Every way the person opens an empty tab ends with the keyboard in the address field, in the real app (headless). A headless window is never
// the window in front, where alone Electron moves the keyboard to a page that loads (focusOnNavigation), so besides the focus events the test
// checks that the app made the new tab's view as an empty one, with that switched off (the setting itself: the test without Electron). macOS only, needs `npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it.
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

async function until(read, what, ms = 15000) {
  const end = Date.now() + ms;
  let value;
  while (Date.now() < end) {
    try { value = await read(); if (value) return value; } catch (error) { value = error.message; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

test('T-Agent Browser: a new empty tab has the keyboard in the address field', { timeout: 120000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Page</title><input autofocus>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const userData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-new-tab-focus-')));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `http://127.0.0.1:${server.address().port}/` },
    });
    const first = await uiWindow(app);
    await first.waitForSelector('#address');
    await app.evaluate(({ app: electronApp, webContents }) => {
      globalThis.focusLog = [];
      const watch = contents => contents.on('focus', () => globalThis.focusLog.push(contents.id));
      webContents.getAllWebContents().forEach(watch);
      electronApp.on('web-contents-created', (_event, contents) => watch(contents));
    });
    // What the main process has: the pages that are empty tabs, and the UI page and the tab of the newest window.
    const emptyTabs = () => app.evaluate(({ webContents }) => webContents.getAllWebContents()
      .filter(each => each.getURL().startsWith('tagent-browser://newtab') && !each.isLoading())
      .map(each => ({ id: each.id, empty: each.taAwaitsPage === true })));
    const webPageFocus = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().find(each => each.getURL().startsWith('http')).focus());
    const menu = id => app.evaluate(({ Menu }, item) => { Menu.getApplicationMenu().getMenuItemById(item).click(); }, id);
    const uiPages = () => app.windows().filter(page => page.url().endsWith('/ui/dist/index.html'));

    const check = async (what, open, { newWindow = false } = {}) => {
      const before = new Set((await emptyTabs()).map(tab => tab.id));
      const pagesBefore = new Set(uiPages());
      await app.evaluate(() => { globalThis.focusLog.length = 0; });
      await open();
      const tab = await until(async () => (await emptyTabs()).find(each => !before.has(each.id)), `${what}: the New Tab page`);
      const ui = newWindow ? await until(() => uiPages().find(page => !pagesBefore.has(page)), `${what}: the new window`) : first;
      await until(() => ui.evaluate(() => document.activeElement?.id === 'address' && document.activeElement.value === ''), `${what}: the address field`);
      await new Promise(resolve => setTimeout(resolve, 500)); // anything that would take the keyboard back after the load
      assert.equal(tab.empty, true, `${what}: the page must not take the keyboard when it loads`);
      const log = await app.evaluate(() => globalThis.focusLog.slice());
      assert.ok(!log.includes(tab.id), `${what}: the new tab's page was focused`);
      await ui.keyboard.type('typed');
      assert.equal(await ui.inputValue('#address'), 'typed', `${what}: typing goes to the address field`);
    };

    await until(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some(each => each.getTitle() === 'Page' && !each.isLoading())), 'the start page');
    await webPageFocus();
    await check('Cmd+T', () => menu('newTab'));
    // The field still has the keyboard and a draft: the next tab starts empty.
    await check('Cmd+T while typing', () => menu('newTab'));
    await check('the new tab button', () => first.click('#new'));
    await check('New Window', () => menu('newWindow'), { newWindow: true });
    await check('New Private Window', () => menu('newPrivateWindow'), { newWindow: true });
  } finally {
    await app?.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
