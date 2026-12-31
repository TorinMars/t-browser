// Starts the real T-Browser (Electron, headless, a temporary profile) and checks the tree of a folder of the bookmarks bar: it opens when the
// pointer rests on the folder, switches to another, opens a sub-folder, opens a bookmark and closes. "The folder tree" in
// docs/design/browser-app-bubbles.md. Part of `npm run test:electron`. TA_TEST_SHOTS=<folder> writes a picture of an open tree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const SHOTS = process.env.TA_TEST_SHOTS || '';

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
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

// The window's own page, the page in front and the tree's view, laid over each other as the window stacks them (no hidden window can be captured whole).
async function picture(app, ui, tab, tree, file) {
  const { chromium } = require('playwright');
  if (!fs.existsSync(chromium.executablePath())) return;
  const win = await app.browserWindow(ui);
  const places = await win.evaluate(each => ({ size: each.contentView.getBounds(), views: each.contentView.children.filter(view => view.getVisible()).map(view => ({ url: view.webContents.getURL(), ...view.getBounds() })) }));
  const layers = [{ x: 0, y: 0, width: places.size.width, height: places.size.height, png: await ui.screenshot() }];
  for (const [page, match] of [[tab, tab.url()], [tree, 'bubble.html']]) {
    const at = places.views.find(view => view.url === match || view.url.endsWith(match));
    if (at) layers.push({ ...at, png: await page.screenshot({ omitBackground: true }) });
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: places.size.width, height: places.size.height } });
    await page.setContent(`<body style="margin:0">${layers.map(layer => `<img style="position:absolute;left:${layer.x}px;top:${layer.y}px;width:${layer.width}px;height:${layer.height}px" src="data:image/png;base64,${layer.png.toString('base64')}">`).join('')}</body>`);
    await page.screenshot({ path: file });
  } finally { await browser.close(); }
}

test('hover opens a folder\'s tree, switches between folders, opens a sub-folder and a bookmark; a press elsewhere and Escape close it', { timeout: 180000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Page ${req.url.slice(1)}</title><body style="font:16px system-ui;background:#fff;color:#222;padding:24px">A sample page</body>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-tree-'));
  let app;
  try {
    app = await _electron.launch({ executablePath: ELECTRON, args: [APP], env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1' }, timeout: 60000 });
    const ui = await uiWindow(app);
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    await until(list, each => each.tabs.length > 0, 'the first tab');
    await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [(await list()).activeId, `${base}/start`]);
    await until(list, each => each.tabs[0].title === 'Page start' && !each.tabs[0].loading, 'the page');
    await ui.evaluate(async url => {
      const { bookmarks } = window.tagentBrowser;
      const tools = await bookmarks.addFolder({ title: 'TOOLS', parentId: 'bar' });
      for (const name of ['Build status', 'Dashboards of the whole team with a very long title that is cut', 'Logs']) await bookmarks.add({ title: name, url: `${url}/${name.split(' ')[0]}`, parentId: tools.id });
      const more = await bookmarks.addFolder({ title: 'Databases', parentId: tools.id });
      for (const name of ['Primary', 'Replica', 'Cache']) await bookmarks.add({ title: name, url: `${url}/${name}`, parentId: more.id });
      await bookmarks.addFolder({ title: 'Archive', parentId: tools.id });
      const docs = await bookmarks.addFolder({ title: 'DOCS', parentId: 'bar' });
      await bookmarks.add({ title: 'Handbook', url: `${url}/handbook`, parentId: docs.id });
      await bookmarks.add({ title: 'Mail', url: `${url}/mail`, parentId: 'bar' });
    }, base);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('toggleBookmarksBar').click());
    await ui.waitForSelector('.bookmark.folder');
    // A hidden window is not the focused one, and nothing opens on hover in a window that is not.
    await app.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => true; });

    const win = await app.browserWindow(ui);
    const top = () => win.evaluate(each => {
      const view = each.contentView.children.at(-1);
      return { url: view.webContents.getURL(), visible: view.getVisible(), bounds: view.getBounds(), focused: view.webContents.isFocused() };
    });
    const shown = () => until(top, view => view.url.endsWith('/ui/dist/bubble.html') && view.visible, 'the tree on top');
    const gone = () => until(top, view => !view.url.endsWith('/ui/dist/bubble.html'), 'the tree to close');
    const folder = title => ui.locator(`.bookmark.folder:has-text("${title}")`);

    await folder('TOOLS').hover();
    const view = await shown();
    const button = await folder('TOOLS').boundingBox();
    assert.equal(view.bounds.y, Math.round(button.y + button.height), 'no gap under the button');
    assert.equal(view.focused, false, 'the pointer does not move the keyboard');
    const tree = await until(async () => app.windows().find(page => page.url().endsWith('/ui/dist/bubble.html')) || null, Boolean, 'the view\'s page');
    const titles = level => tree.$$eval(`.treeColumn[data-level="${level}"] [role="menuitem"]`, nodes => nodes.map(node => node.textContent));
    await tree.waitForSelector('.treeColumn');
    assert.deepEqual(await titles(0), ['Open All (6)', 'Build status', 'Dashboards of the whole team with a very long title that is cut', 'Logs', 'Databases', 'Archive']);

    // A press on the folder after the hover leaves it open.
    await folder('TOOLS').click();
    await new Promise(resolve => setTimeout(resolve, 500));
    await shown();

    // The other folder, at once.
    await folder('DOCS').hover();
    await tree.waitForSelector('.treeRow:has-text("Handbook")');
    await shown();
    await folder('TOOLS').hover();
    await tree.waitForSelector('.treeRow:has-text("Databases")');

    // Into the tree and on to the sub-folder; it stays.
    await tree.hover('.treeRow:has-text("Databases")');
    await tree.waitForSelector('.treeColumn[data-level="1"]');
    assert.deepEqual(await titles(1), ['Open All (3)', 'Primary', 'Replica', 'Cache']);
    await tree.hover('.treeRow:has-text("Replica")');
    await new Promise(resolve => setTimeout(resolve, 600));
    await shown();
    if (SHOTS) {
      const tab = app.windows().find(page => page.url() === `${base}/start`);
      fs.mkdirSync(SHOTS, { recursive: true });
      await picture(app, ui, tab, tree, path.join(SHOTS, 'bookmark-tree.png'));
    }

    await tree.click('.treeRow:has-text("Replica")');
    await until(list, each => each.tabs.find(tab => tab.id === each.activeId).url === `${base}/Replica`, 'the bookmark in the tab in front');
    await gone();

    // Away from the button and the columns: it closes after a moment.
    await ui.locator('.bookmark:has-text("Mail")').hover();
    await folder('TOOLS').hover();
    await shown();
    await tree.waitForSelector('.treeColumn');
    await tree.mouse.move(700, 300);
    await gone();

    // Cmd+click opens a background tab; a press beside the columns closes.
    await folder('DOCS').click();
    await shown();
    await tree.click('.treeRow:has-text("Handbook")', { modifiers: ['Meta'] });
    await until(list, each => each.tabs.length === 2 && each.tabs[1].url === `${base}/handbook`, 'the background tab');
    await gone();
    await folder('DOCS').click();
    await shown();
    await tree.waitForSelector('.treeColumn');
    await tree.mouse.click(700, 300);
    await gone();

    // Escape in the window's page, which has the keyboard.
    await folder('DOCS').click();
    await shown();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
    await gone();
  } finally {
    if (app) await app.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
