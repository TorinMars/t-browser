// Starts the real T-Agent Browser (Electron, headless, a temporary profile) and checks the bubbles over a page: page info from the lock, the
// bookmark bubble from the star and Cmd+D, tab search, and the address field's suggestions. "Bubble layer" in docs/design/browser-app-bubbles.md. Part of `npm run test:electron`.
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
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': ['one=1; Path=/', 'two=2; Path=/'] });
    res.end(`<!doctype html><title>${req.url === '/second' ? 'Second' : 'Invoices'}</title><p>page</p>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

async function withApp(t, run) {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const served = await startServer();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-bubbles-'));
  let app;
  try {
    app = await _electron.launch({ executablePath: ELECTRON, args: [APP], env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1' }, timeout: 60000 });
    const ui = await uiWindow(app);
    await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.length > 0, 'the first tab');
    await run({ app, ui, ...served });
  } finally {
    if (app) await app.close().catch(() => {});
    served.server.closeAllConnections();
    served.server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

// The window's own page draws the lock of an http page. What it shows instead is in the message when it does not.
const lockShown = page => until(() => page.evaluate(async () => ({
  lock: document.querySelector('.lock')?.dataset.lock || null,
  address: document.getElementById('address')?.value,
  focused: document.activeElement?.id,
  tabs: [...document.querySelectorAll('.tab .title')].map(node => node.textContent),
  main: (await window.tagentBrowser.tabs.list()).tabs.map(tab => tab.url),
})), shown => shown.lock === 'insecure', 'the lock of the page', 30000);

// Loads an address in the active tab of a window, as the person typing it does, and waits for the lock of it.
async function visit(page, address) {
  const { activeId } = await page.evaluate(() => window.tagentBrowser.tabs.list());
  await page.evaluate(([id, text]) => window.tagentBrowser.tabs.navigate(id, text), [activeId, address]);
  await until(() => page.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.some(tab => tab.id === activeId && tab.title === 'Invoices' && !tab.loading), 'the page');
  await lockShown(page);
  return activeId;
}

// The topmost child of the window of a UI page: what it shows and where, and whether it is visible.
const topChild = async (app, ui) => {
  const win = await app.browserWindow(ui);
  return win.evaluate(each => {
    const view = each.contentView.children.at(-1);
    return { url: view.webContents.getURL(), visible: view.getVisible(), bounds: view.getBounds(), window: each.contentView.getBounds() };
  });
};
const bubbleShown = (app, ui) => until(() => topChild(app, ui), top => top.url.endsWith('/ui/dist/bubble.html') && top.visible, 'the bubble on top');
const bubbleGone = (app, ui) => until(() => topChild(app, ui), top => !top.url.endsWith('/ui/dist/bubble.html'), 'the bubble to close');
// The page of the bubble view that shows `selector` (a window has one bubble view; a private window has its own).
const bubblePage = (app, selector) => until(async () => {
  for (const page of app.windows().filter(each => each.url().endsWith('/ui/dist/bubble.html'))) {
    if (await page.$(selector).catch(() => null)) return page;
  }
  return null;
}, Boolean, `the bubble with ${selector}`);
// The box has the keyboard: the page has shown it and put the focus inside.
const focused = page => until(() => page.evaluate(() => Boolean(document.querySelector('#bubble')?.contains(document.activeElement))), Boolean, 'the focus in the bubble');

test('page info: a visible view above the page inside the window, with the site and its cookies; Escape and a tab change close it', { timeout: 180000 }, async t => {
  await withApp(t, async ({ app, ui, base }) => {
    const first = await visit(ui, `${base}/invoices`);
    await ui.click('.lock');
    const top = await bubbleShown(app, ui);
    const { bounds, window } = top;
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= window.width && bounds.y + bounds.height <= window.height, JSON.stringify(top));
    assert.ok(bounds.width === 374 && bounds.height > 100 && bounds.height < window.height - 40, JSON.stringify(top));
    const page = await bubblePage(app, '#pageInfo');
    assert.equal(await page.textContent('#bubbleTitle'), new URL(base).host);
    assert.match(await page.textContent('#connection'), /Connection is not secure/);
    assert.equal(await page.textContent('#cookieCount'), '2 cookies in use');
    await ui.waitForSelector('.lock[aria-expanded="true"]');
    // An agent session is not shown the bubble as a tab.
    assert.deepEqual(await app.evaluate(() => globalThis.__taTest.tabHost.tabs().map(tab => tab.url)), [`${base}/invoices`]);
    await focused(page);
    await page.keyboard.press('Escape');
    await bubbleGone(app, ui);
    await ui.waitForSelector('.lock[aria-expanded="false"]');

    await ui.click('.lock');
    await bubbleShown(app, ui);
    await ui.evaluate(() => window.tagentBrowser.tabs.create(''));
    await bubbleGone(app, ui);
    await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), first);
    await lockShown(ui);
    await ui.click('.lock');
    await bubbleShown(app, ui);
    await ui.click('.lock');
    await bubbleGone(app, ui);
  });
});

test('the bookmark bubble renames the bookmark it added, and Remove, opened by Cmd+D, deletes it', { timeout: 180000 }, async t => {
  await withApp(t, async ({ app, ui, base }) => {
    const address = `${base}/invoices`;
    await visit(ui, address);
    const bar = () => ui.evaluate(() => window.tagentBrowser.bookmarks.bar());
    await ui.click('#bookmark');
    await bubbleShown(app, ui);
    let page = await bubblePage(app, '#bookmarkBubble');
    assert.equal(await page.textContent('#bubbleTitle'), 'Bookmark added');
    assert.deepEqual((await bar()).map(item => [item.title, item.url]), [['Invoices', address]]);
    await focused(page);
    await page.fill('#bookmarkName', 'Acme invoices');
    await page.press('#bookmarkName', 'Enter');
    await bubbleGone(app, ui);
    await until(bar, list => list.length === 1 && list[0].title === 'Acme invoices', 'the new name in the store');

    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('bookmarkThisPage').click());
    await bubbleShown(app, ui);
    page = await bubblePage(app, '#bookmarkBubble');
    await until(() => page.textContent('#bubbleTitle'), title => title === 'Edit bookmark', 'the edit title');
    await focused(page);
    await page.click('#bookmarkRemove');
    await bubbleGone(app, ui);
    await until(bar, list => list.length === 0, 'the bookmark to go');
  });
});

test('tab search: both tabs listed, Return goes to the other one, closing its row leaves the list open', { timeout: 180000 }, async t => {
  await withApp(t, async ({ app, ui, base }) => {
    const first = await visit(ui, `${base}/invoices`);
    await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/second`);
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    const state = await until(list, each => each.tabs.some(tab => tab.title === 'Second' && !tab.loading), 'the second tab');
    const second = state.tabs.find(tab => tab.title === 'Second').id;
    await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), first);
    await ui.click('#tabSearch');
    await bubbleShown(app, ui);
    let page = await bubblePage(app, '#tabSearch');
    const titles = () => page.$$eval('.tabRow.open .tabRowTitle', nodes => nodes.map(node => node.textContent));
    assert.deepEqual(await titles(), ['Invoices', 'Second']);
    await focused(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await until(list, each => each.activeId === second, 'the other tab in front');
    await bubbleGone(app, ui);

    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('searchTabs').click());
    await bubbleShown(app, ui);
    page = await bubblePage(app, '#tabSearch');
    await focused(page);
    await page.hover(`.tabRow[data-id="${second}"]`);
    await page.click(`.tabRow[data-id="${second}"] .tabRowClose`);
    await until(titles, each => each.length === 1, 'the closed tab to leave the list');
    await until(() => page.$$eval('.tabRow.closed .tabRowTitle', nodes => nodes.map(node => node.textContent)), each => each.includes('Second'), 'the tab under Recently closed');
    assert.equal((await list()).activeId, first);
    await bubbleShown(app, ui);
    await page.keyboard.press('Escape');
    await bubbleGone(app, ui);
  });
});

test('typing an address lists suggestions over the page, which stays visible, and a press on a row loads it', { timeout: 180000 }, async t => {
  await withApp(t, async ({ app, ui, base }) => {
    await visit(ui, `${base}/invoices`);
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    await ui.evaluate(url => window.tagentBrowser.bookmarks.add({ title: 'Zebra ledger', url, parentId: 'bar' }), `${base}/second`);
    await ui.click('#address');
    await ui.fill('#address', 'zebra');
    const top = await bubbleShown(app, ui);
    const field = await ui.locator('#addressField').boundingBox();
    assert.equal(top.bounds.width, Math.round(field.width) + 24, JSON.stringify([top, field]));
    assert.equal(top.bounds.y, Math.round(field.y + field.height), 'directly under the field');
    // The page in front is still shown beneath the list, and the list did not take the keyboard.
    const pageShown = await app.evaluate(({ BrowserWindow }, address) => BrowserWindow.getAllWindows().flatMap(win => win.contentView.children)
      .filter(view => view.webContents.getURL() === address).map(view => view.getVisible()), `${base}/invoices`);
    assert.deepEqual(pageShown, [true]);
    assert.equal(await ui.evaluate(() => document.activeElement.id), 'address');
    assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().some(each => each.getURL().endsWith('/bubble.html') && each.isFocused())), false);
    const page = await bubblePage(app, '#suggestions');
    await page.dispatchEvent('.suggestion.bookmark', 'mousedown', { button: 0 });
    await until(list, state => state.tabs.find(tab => tab.id === state.activeId)?.url === `${base}/second`, 'the picked address');
    await bubbleGone(app, ui);
    await until(() => ui.evaluate(() => document.activeElement?.id || ''), id => id !== 'address', 'the field to let go');
  });
});

test('a private window has its own bubble, without Site settings', { timeout: 180000 }, async t => {
  await withApp(t, async ({ app, ui, base }) => {
    const before = new Set(app.windows());
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('newPrivateWindow').click());
    const own = await until(async () => app.windows().find(each => !before.has(each) && /\/ui\/dist\/index\.html$/.test(each.url())) || null, Boolean, 'the private window');
    await own.waitForLoadState('load');
    await until(() => own.evaluate(() => window.tagentBrowser.tabs.list()), list => list.tabs.length > 0, 'the first private tab');
    await visit(own, `${base}/invoices`);
    await own.click('.lock');
    await bubbleShown(app, own);
    const page = await bubblePage(app, '#pageInfo');
    assert.equal(await page.textContent('#cookieCount'), '2 cookies in use');
    assert.equal(await page.$('#siteSettings'), null);
    assert.equal((await topChild(app, ui)).url.endsWith('bubble.html'), false, 'nothing in the normal window');
  });
});
