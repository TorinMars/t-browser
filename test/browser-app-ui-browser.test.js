// The chrome UI of T-Browser (item 1.4, ui/, bundled by scripts/build-browser-ui.js) in real Chromium with a fake
// window.tagentBrowser (the preload of the app, main/preload.js) that records every request and lets the test send events.
// Checks: the committed bundle is fresh; the tabs, the active one, select, close (button and middle click), new tab, reorder by dragging (move());
// the address field (shows the address, Enter navigates, Escape reverts, the lock states), Back / Forward / Reload / Stop, the zoom indicator (shown
// off 100%, reset on press), the bookmarks bar toggle with its hint and with bookmarks, a folder and Other bookmarks, the star, the address suggestions, the find bar (search, count, Escape), the extension
// buttons with a badge and their click, Cmd+Left, the lock and the star that open bubbles, the bubble page itself (page info and the bookmark bubble), the Chinese texts, and no horizontal overflow. BROWSER_UI_SHOT=<file.png> saves a 1280x800 screenshot.
// This file came from scripts/test-browser-ui-browser.cjs in t-agent.
const { test, before, after } = require('node:test');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stale } = require('../scripts/build-browser-ui.js');

const PAGE = `file://${path.resolve(__dirname, '..', 'ui', 'dist', 'index.html')}`;
const SHOT = process.env.BROWSER_UI_SHOT || '';

// The fake of window.tagentBrowser, installed before the page's scripts. The test reads window.__calls and calls window.__emit(group, name, payload).
function fakeBrowser({ bookmarks, lang, windowButtons = false, privateWindow = false }) {
  if (lang) { try { localStorage.setItem('ta-lang', lang); } catch { /* blocked */ } }
  const calls = [];
  const listeners = {};
  const on = group => (name, callback) => {
    (listeners[`${group}:${name}`] ||= new Set()).add(callback);
    return () => listeners[`${group}:${name}`].delete(callback);
  };
  window.__calls = calls;
  window.__emit = (group, name, payload) => (listeners[`${group}:${name}`] || []).forEach(callback => callback(payload));
  const tabs = [
    { id: 1, url: 'https://example.com/docs', title: 'Example Docs', loading: false, favicon: null, canGoBack: true, canGoForward: false },
    { id: 2, url: 'http://plain.test/', title: 'Plain site', loading: false, favicon: null, canGoBack: false, canGoForward: false },
    { id: 3, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false },
    { id: 4, url: 'https://news.test/', title: 'News', loading: true, favicon: null, canGoBack: false, canGoForward: false },
  ];
  const rec = (name, result) => (...args) => { calls.push([name, ...args]); return Promise.resolve(typeof result === 'function' ? result(...args) : result); };
  let zoom = 125;
  let storePage = null;
  window.setStorePage = value => { storePage = value; };
  const api = {
    tabs: {
      create: rec('create', {}), close: rec('close', true), activate: rec('activate', true), navigate: rec('navigate', null), back: rec('back', true),
      forward: rec('forward', true), reload: rec('reload', true), stop: rec('stop', true), move: rec('move', (id, index) => index), detach: rec('detach', null),
      moveToWindow: rec('moveToWindow', false), reopenClosed: rec('reopenClosed', null), windows: rec('windows', []),
      list: () => Promise.resolve({ tabs, activeId: 1, windowId: 1 }),
      on: on('tabs'),
    },
    page: {
      find: rec('find', true), stopFind: rec('stopFind', true), zoom: () => Promise.resolve(zoom), resetZoom: () => { calls.push(['resetZoom']); zoom = 100; return Promise.resolve(100); },
      on: on('page'),
    },
    chrome: {
      state: () => Promise.resolve({ bookmarksBar: false, windowButtons, private: privateWindow }),
      // The search engine's suggestions, the native menus and the download button.
      suggestEngine: rec('suggestEngine', []), addressMenu: rec('addressMenu', true), historyMenu: rec('historyMenu', 0),
      downloads: () => Promise.resolve({ visible: false, active: 0, percent: null, unseen: false }), downloadsMenu: rec('downloadsMenu', true), siteSettings: rec('siteSettings', false),
      update: () => Promise.resolve({ version: '' }), restartToUpdate: rec('restartToUpdate', true),
      // Item 1.5: the address suggestions; the fake answers only for text that contains "sugg".
      suggest: rec('suggest', text => (/sugg/i.test(text) ? [{ kind: 'bookmark', url: 'https://bm.test/one', title: 'Bookmarked one' }, { kind: 'history', url: 'https://hist.test/two', title: '' }] : [])),
    },
    data: { on: on('data') },
    extensions: {
      actions: () => Promise.resolve([{ id: 'abcdefgh', title: 'Test extension', icon: null, badge: '7', badgeColor: '#d32f2f' }]),
      actionClick: rec('actionClick', true), on: on('extensions'),
      // The Chrome Web Store button: only a store page has one.
      storePage: () => Promise.resolve(storePage), storeInstall: rec('storeInstall', { ok: true }),
    },
  };
  // The native menus and the sound icon: recorded only.
  api.menus = {
    setMuted: rec('setMuted', true), tab: rec('tabMenu', true),
    bookmarkItem: rec('bookmarkItem', true),
  };
  // Item 1.5: the bookmarks group. `bookmarks` fills the bar; the star keeps a set of bookmarked addresses.
  const marked = new Set();
  const bar = bookmarks ? [{ id: 'b1', kind: 'bookmark', title: 'Docs', url: 'https://docs.test/' }, { id: 'f1', kind: 'folder', title: 'Work' }, { id: 'b2', kind: 'bookmark', title: 'Mail', url: 'https://mail.test/' }] : [];
  api.bubble = { open: rec('bubbleOpen', { open: true }), close: rec('bubbleClose', true), rows: rec('rows', true), treeEnter: rec('treeEnter', true), treeLeave: rec('treeLeave', true) };
  // The stored site icons: one for the first bookmark of the bar.
  api.icons = { get: () => Promise.resolve({ 'docs.test': 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==' }) };
  // The fake's bookmarks are changed by the test (window.__mark), as the bubble and the main process do.
  window.__mark = (url, on) => { if (on) marked.add(url); else marked.delete(url); window.__emit('data', 'bookmarks', {}); };
  api.bookmarks = {
    restore: rec('restore', 1),
    bar: () => Promise.resolve(bar),
    state: url => { calls.push(['state', url]); return Promise.resolve({ bookmarked: marked.has(url), id: marked.has(url) ? 'x' : null }); },
    toggle: (url, title) => {
      calls.push(['toggle', url, title]);
      const was = marked.has(url);
      if (was) marked.delete(url); else marked.add(url);
      setTimeout(() => window.__emit('data', 'bookmarks', {}), 0);
      return Promise.resolve({ bookmarked: !was, removed: [], bookmark: null });
    },
  };
  // A private window: one new tab and one page with its icon as data, and a session gate that must not be asked anything.
  if (privateWindow) {
    tabs.splice(0, tabs.length,
      { id: 1, url: 'tagent-browser://newtab/', title: 'New Tab', loading: false, favicon: null, canGoBack: false, canGoForward: false },
      { id: 2, url: 'https://example.com/', title: 'Example', loading: false, favicon: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', canGoBack: false, canGoForward: false });
    api.gate = { on: () => { calls.push(['gate']); return () => {}; }, state: () => { calls.push(['gate']); return Promise.resolve(null); }, act: rec('gate') };
  }
  window.tagentBrowser = api;
}

async function open(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOT ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(fakeBrowser, options);
  await page.goto(PAGE);
  await page.waitForSelector('.tab');
  return { page, context, errors };
}
const calls = page => page.evaluate(() => window.__calls.map(call => call.slice()));
const emit = (page, group, name, payload) => page.evaluate(([g, n, p]) => window.__emit(g, n, p), [group, name, payload]);
const called = async (page, name) => (await calls(page)).filter(call => call[0] === name);
const clear = page => page.evaluate(() => { window.__calls.length = 0; });

// Skipped, not failed, on a machine without Playwright's Chromium.
const SKIP = fs.existsSync(chromium.executablePath()) ? false : "Playwright's Chromium is not installed: run npx playwright install chromium";

let browser;
if (!SKIP) before(async () => { browser = await chromium.launch(); });
// Closing the browser closes the contexts a failed case left open, so node --test ends.
after(async () => { await browser?.close(); });

test('the committed bundle of the chrome UI is fresh', { skip: SKIP }, async () => {
  const names = await stale();
  assert.deepEqual(names, [], `ui/dist is stale (${names.join(', ')}): run node scripts/build-browser-ui.js`);
});

test('tabs, address field, star, suggestions, find bar, extension buttons and layout', { skip: SKIP }, async () => {
  const { page, context, errors } = await open(browser);

  // The tabs.
  assert.deepEqual(await page.$$eval('.tab .title', nodes => nodes.map(node => node.textContent)), ['Example Docs', 'Plain site', 'New Tab', 'News']);
  assert.deepEqual(await page.$$eval('.tab', nodes => nodes.map(node => node.classList.contains('active'))), [true, false, false, false]);
  await page.click('.tab[data-tab-id="2"] .title');
  assert.deepEqual((await called(page, 'activate'))[0], ['activate', 2]);
  await emit(page, 'tabs', 'activated', { id: 2 });
  await page.waitForFunction(() => document.querySelector('.tab[data-tab-id="2"]').classList.contains('active'));
  await page.click('.tab[data-tab-id="3"] .close', { force: true });
  assert.deepEqual((await called(page, 'close'))[0], ['close', 3]);
  await page.dispatchEvent('.tab[data-tab-id="4"]', 'auxclick', { button: 1 });
  assert.deepEqual((await called(page, 'close'))[1], ['close', 4]);
  await page.click('#new');
  assert.deepEqual((await called(page, 'create'))[0], ['create', '']);
  await emit(page, 'tabs', 'created', { tab: { id: 9, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false }, index: 4 });
  await page.waitForSelector('.tab[data-tab-id="9"]');
  await emit(page, 'tabs', 'title', { id: 9, title: 'Fresh' });
  await page.waitForFunction(() => document.querySelector('.tab[data-tab-id="9"] .title').textContent === 'Fresh');
  await emit(page, 'tabs', 'closed', { id: 9 });
  await page.waitForFunction(() => !document.querySelector('.tab[data-tab-id="9"]'));

  // Reordering: tab 1 dragged to the right half of tab 3 lands at index 2 (move(1, 2)).
  await clear(page);
  const box = await page.locator('.tab[data-tab-id="3"]').boundingBox();
  await page.locator('.tab[data-tab-id="1"]').dragTo(page.locator('.tab[data-tab-id="3"]'), { targetPosition: { x: box.width - 6, y: 12 } });
  assert.deepEqual((await called(page, 'move'))[0], ['move', 1, 2]);
  await emit(page, 'tabs', 'moved', { id: 1, index: 2 });
  await page.waitForFunction(() => [...document.querySelectorAll('.tab')].map(node => node.dataset.tabId).join() === '2,3,1,4');

  // Without the macOS traffic lights the strip has its normal padding; its empty space is the window's drag region, the tabs are not.
  const regions = () => page.evaluate(() => {
    const region = node => getComputedStyle(node).webkitAppRegion;
    const strip = document.getElementById('strip');
    return { left: getComputedStyle(strip).paddingLeft, strip: region(strip), tab: region(strip.querySelector('.tab')), button: region(document.getElementById('new')) };
  });
  assert.deepEqual(await regions(), { left: '8px', strip: 'drag', tab: 'no-drag', button: 'no-drag' });
  await emit(page, 'page', 'windowButtons', { visible: true });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).paddingLeft === '80px');

  // While a tab is dragged the empty strip belongs to the page: a drop after the last tab moves it to the end, one on the room of the
  // traffic lights to the start, and neither is a tab dragged out. The drag region comes back afterwards.
  await clear(page);
  const during = page.evaluate(() => new Promise(resolve => document.addEventListener('dragover', () => resolve(getComputedStyle(document.getElementById('strip')).webkitAppRegion), { once: true })));
  const room = await page.locator('.dragRoom').boundingBox();
  assert.ok(room.width >= 40);
  await page.locator('.tab[data-tab-id="3"]').dragTo(page.locator('.dragRoom'), { targetPosition: { x: room.width - 10, y: 20 } });
  assert.equal(await during, 'no-drag');
  assert.deepEqual((await called(page, 'move'))[0], ['move', 3, 3]);
  await page.locator('.tab[data-tab-id="4"]').dragTo(page.locator('#strip'), { targetPosition: { x: 20, y: 20 } });
  assert.deepEqual((await called(page, 'move'))[1], ['move', 4, 0]);
  assert.equal((await called(page, 'detach')).length, 0);
  assert.equal((await regions()).strip, 'drag');
  // A tab that closes while it is dragged sends no dragend: the drag region still comes back.
  await page.dispatchEvent('.tab[data-tab-id="4"]', 'dragstart', { dataTransfer: await page.evaluateHandle(() => new DataTransfer()) });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).webkitAppRegion === 'no-drag');
  await emit(page, 'tabs', 'closed', { id: 4 });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).webkitAppRegion === 'drag');
  await emit(page, 'tabs', 'created', { tab: { id: 4, url: 'https://news.test/', title: 'News', loading: false, favicon: null, canGoBack: false, canGoForward: false }, index: 3 });
  // Many tabs in a narrow window: the tabs shrink, the New tab button and 40px of drag room stay in the window.
  await page.setViewportSize({ width: 480, height: 800 });
  const extra = Array.from({ length: 12 }, (_, i) => 20 + i);
  for (const id of extra) await emit(page, 'tabs', 'created', { tab: { id, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false }, index: 99 });
  await page.waitForSelector('.tab[data-tab-id="31"]');
  const narrow = await page.evaluate(() => ({ room: document.querySelector('.dragRoom').getBoundingClientRect(), button: document.getElementById('new').getBoundingClientRect().right }));
  assert.ok(narrow.room.width >= 40 && narrow.room.right <= 480 && narrow.button <= narrow.room.left, JSON.stringify(narrow));
  for (const id of extra) await emit(page, 'tabs', 'closed', { id });
  await page.waitForFunction(() => document.querySelectorAll('.tab').length === 4);
  await page.setViewportSize({ width: 1280, height: 800 });
  await emit(page, 'page', 'windowButtons', { visible: false });

  // The address field of the tab in front (2: an http page), its lock, Enter and Escape.
  assert.equal(await page.inputValue('#address'), 'http://plain.test/');
  assert.equal(await page.getAttribute('.lock', 'data-lock'), 'insecure');
  await page.click('#address');
  await page.fill('#address', 'example.org');
  await page.press('#address', 'Enter');
  assert.deepEqual((await called(page, 'navigate'))[0], ['navigate', 2, 'example.org']);
  await page.click('#address');
  await page.fill('#address', 'typed but not sent');
  await page.press('#address', 'Escape');
  assert.equal(await page.inputValue('#address'), 'http://plain.test/');
  await emit(page, 'tabs', 'url', { id: 2, url: 'https://secure.test/', canGoBack: true, canGoForward: true });
  await page.waitForFunction(() => document.querySelector('.lock').dataset.lock === 'secure');
  assert.equal(await page.inputValue('#address'), 'https://secure.test/');
  assert.equal(await page.isDisabled('#back'), false);
  assert.equal(await page.isDisabled('#forward'), false);
  await page.click('#back'); await page.click('#forward'); await page.click('#reload');
  assert.deepEqual((await calls(page)).slice(-3).map(call => call.join(':')), ['back:2', 'forward:2', 'reload:2']);
  await emit(page, 'tabs', 'loading', { id: 2, loading: true });
  await page.waitForSelector('#stop');
  assert.equal(await page.$('#reload'), null);
  await page.click('#stop');
  assert.deepEqual((await called(page, 'stop'))[0], ['stop', 2]);
  await emit(page, 'tabs', 'loading', { id: 2, loading: false });
  await page.waitForSelector('#reload');

  // A blank tab in front: an empty field with the keyboard in it, and no lock.
  await emit(page, 'tabs', 'activated', { id: 3 });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'address');
  assert.equal(await page.inputValue('#address'), '');
  assert.equal(await page.$('.lock'), null);
  // Another empty tab while the field still has the keyboard (Cmd+T while typing): what was typed is not carried into it.
  await page.keyboard.type('half typed');
  await emit(page, 'tabs', 'created', { tab: { id: 90, url: 'about:blank', title: '' }, index: 4 });
  await emit(page, 'tabs', 'activated', { id: 90 });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'address' && document.activeElement.value === '');
  await page.keyboard.type('next');
  assert.equal(await page.inputValue('#address'), 'next');
  await emit(page, 'tabs', 'closed', { id: 90 });
  await emit(page, 'tabs', 'activated', { id: 2 });

  // Cmd+Left outside a text field is Back; in the field it is not.
  await page.evaluate(() => document.activeElement.blur());
  await clear(page);
  await page.keyboard.press('Meta+ArrowLeft');
  assert.deepEqual((await called(page, 'back'))[0], ['back', 2]);
  await page.click('#address'); await clear(page);
  await page.keyboard.press('Meta+ArrowLeft');
  assert.equal((await called(page, 'back')).length, 0);
  await page.press('#address', 'Escape');

  // The zoom indicator: shown at 125 %, pressed it resets, hidden at 100 %.
  await emit(page, 'page', 'zoom', { percent: 125 });
  await page.waitForSelector('#zoom');
  assert.equal(await page.textContent('#zoom .zoomText'), '125%');
  await page.click('#zoom');
  assert.deepEqual((await called(page, 'resetZoom'))[0], ['resetZoom']);
  await emit(page, 'page', 'zoom', { percent: 100 });
  await page.waitForFunction(() => !document.querySelector('#zoom'));

  // The lock: an http page says "Not secure" in words; a press opens the page info bubble at the button, which looks pressed while it is open, and
  // a press while it is open closes it. Other pages have no bubble.
  await emit(page, 'tabs', 'url', { id: 2, url: 'http://plain.test/', canGoBack: true, canGoForward: true });
  await page.waitForFunction(() => document.querySelector('.lock').dataset.lock === 'insecure');
  assert.equal((await page.textContent('.lock')).trim(), 'Not secure');
  await clear(page);
  await page.click('.lock');
  const lock = await page.locator('.lock').boundingBox();
  const [, kind, anchor] = (await called(page, 'bubbleOpen'))[0];
  assert.equal(kind, 'pageInfo');
  assert.deepEqual([Math.round(anchor.x), Math.round(anchor.y), Math.round(anchor.width)], [Math.round(lock.x), Math.round(lock.y), Math.round(lock.width)]);
  assert.equal((await called(page, 'siteSettings')).length, 0);
  await emit(page, 'page', 'bubble', { kind: 'pageInfo' });
  await page.waitForSelector('.lock[aria-expanded="true"]');
  assert.equal(await page.getAttribute('#bookmark', 'aria-expanded'), 'false');
  await clear(page);
  await page.click('.lock');
  assert.deepEqual(await calls(page), [['bubbleClose', 'anchor']]);
  await emit(page, 'page', 'bubble', { kind: null });
  await page.waitForSelector('.lock[aria-expanded="false"]');
  await emit(page, 'tabs', 'url', { id: 2, url: 'https://secure.test/', canGoBack: true, canGoForward: true });
  await page.waitForFunction(() => document.querySelector('.lock').dataset.lock === 'secure');

  // The star: disabled on a blank page, filled when the page is bookmarked; pressing it, or Cmd+D, opens the bookmark bubble.
  await emit(page, 'tabs', 'activated', { id: 3 });
  await page.waitForFunction(() => document.getElementById('bookmark').disabled);
  await emit(page, 'tabs', 'activated', { id: 2 });
  await page.waitForFunction(() => !document.getElementById('bookmark').disabled);
  assert.equal(await page.getAttribute('#bookmark', 'aria-label'), 'Bookmark this page');
  await clear(page);
  await page.click('#bookmark');
  assert.equal((await called(page, 'bubbleOpen'))[0][1], 'bookmark');
  assert.equal((await called(page, 'toggle')).length, 0, 'a press of the star removes nothing');
  await page.evaluate(() => window.__mark('https://secure.test/', true));
  await page.waitForFunction(() => document.getElementById('bookmark').classList.contains('marked'));
  assert.equal(await page.getAttribute('#bookmark', 'aria-label'), 'Edit bookmark');
  await clear(page);
  await emit(page, 'page', 'bookmarkBubble', { added: true });
  const [opened] = await called(page, 'bubbleOpen');
  assert.deepEqual([opened[1], opened[3]], ['bookmark', { added: true }]);
  assert.ok(opened[2].width > 0, 'at the star');
  await page.evaluate(() => window.__mark('https://secure.test/', false));
  await page.waitForFunction(() => !document.getElementById('bookmark').classList.contains('marked'));

  // The suggestions: bookmarks and history while typing. The window's page draws no list: it hands the rows and the highlight to the bubble over
  // the page (main/bubbles.js), and keeps the keys.
  await page.click('#address');
  await clear(page);
  await page.fill('#address', 'sugg');
  const lastRows = async () => (await called(page, 'rows')).pop();
  const rowsWith = highlight => page.waitForFunction(value => window.__calls.some(call => call[0] === 'rows' && call[1] && call[3] === value), highlight);
  const listClosed = () => page.waitForFunction(() => { const last = window.__calls.filter(call => call[0] === 'rows').pop(); return Boolean(last) && last[1] === null; });
  await rowsWith(-1);
  const [, under, rows] = await lastRows();
  assert.deepEqual(rows, [{ kind: 'bookmark', url: 'https://bm.test/one', title: 'Bookmarked one' }, { kind: 'history', url: 'https://hist.test/two', title: '' }]);
  const field = await page.locator('#addressField').boundingBox();
  assert.deepEqual([under.x, under.y, under.width, under.height], [field.x, field.y, field.width, field.height], 'under the address field, as wide');
  assert.equal(await page.$('#suggestions'), null);
  await clear(page);
  await page.keyboard.press('ArrowDown');
  await rowsWith(0);
  await page.keyboard.press('ArrowDown');
  await rowsWith(1);
  await clear(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp'); // wraps to the last one
  await rowsWith(1);
  // The pointer over a row of the bubble: the keys go on from there.
  await emit(page, 'page', 'suggestionHover', { index: 0 });
  await rowsWith(0);
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => window.__calls.filter(call => call[0] === 'rows').pop()[3] === 1);
  await page.keyboard.press('Enter');
  assert.deepEqual((await called(page, 'navigate')).pop(), ['navigate', 2, 'https://hist.test/two']);
  await listClosed();
  // Escape closes the list first.
  await page.click('#address');
  await clear(page);
  await page.fill('#address', 'sugg again');
  await rowsWith(-1);
  await clear(page);
  await page.press('#address', 'Escape');
  await listClosed();
  assert.equal(await page.inputValue('#address'), 'sugg again', 'the first Escape only closes the list');
  // A pick in the bubble: the main process navigates and says so; the field lets go and the list closes.
  await page.fill('#address', 'sugg click');
  await clear(page);
  await page.waitForFunction(() => window.__calls.some(call => call[0] === 'rows' && call[1]));
  await clear(page);
  await emit(page, 'page', 'addressDone', {});
  await listClosed();
  assert.equal(await page.evaluate(() => document.activeElement.id), '');
  await clear(page);

  // Tab search: the button at the right end of the strip opens the bubble there, and so does Window > Search Tabs.
  assert.equal(await page.$('#tabList'), null);
  await page.click('#tabSearch');
  const [pressed] = await called(page, 'bubbleOpen');
  assert.equal(pressed[1], 'tabSearch');
  assert.ok(pressed[2].x + pressed[2].width > 1240, 'at the right end of the strip');
  await emit(page, 'page', 'bubble', { kind: 'tabSearch' });
  await page.waitForSelector('#tabSearch[aria-expanded="true"]');
  await emit(page, 'page', 'bubble', { kind: null });
  await clear(page);
  await emit(page, 'page', 'searchTabs', {});
  assert.equal((await called(page, 'bubbleOpen'))[0][1], 'tabSearch');
  await clear(page);

  // The bookmarks bar: toggled by the menu's command, with the hint while it is empty.
  assert.equal(await page.$('#bookmarks'), null);
  await emit(page, 'page', 'bookmarksBar', { visible: true });
  await page.waitForSelector('#bookmarks .bookmarksHint');
  const bar = await page.locator('#bookmarks').boundingBox();
  assert.equal(bar.y, 80);
  assert.equal(bar.height, 32);
  await emit(page, 'page', 'bookmarksBar', { visible: false });
  await page.waitForFunction(() => !document.querySelector('#bookmarks'));

  // The find bar: shown by the menu, searches as the person types, shows the count, Escape closes it.
  assert.equal(await page.evaluate(() => document.getElementById('find').classList.contains('open')), false);
  await emit(page, 'page', 'openFind', { text: '', search: false });
  await page.waitForFunction(() => document.getElementById('find').classList.contains('open'));
  await page.fill('#findText', 'needle');
  assert.deepEqual((await called(page, 'find')).pop(), ['find', 'needle']);
  await emit(page, 'page', 'found', { matches: 3, active: 1 });
  await page.waitForFunction(() => document.getElementById('findCount').textContent === '1/3');
  await page.press('#findText', 'Enter');
  assert.deepEqual((await called(page, 'find')).pop(), ['find', 'needle', { forward: true, findNext: true }]);
  await page.press('#findText', 'Escape');
  assert.equal((await called(page, 'stopFind')).length, 1);
  await page.waitForFunction(() => !document.getElementById('find').classList.contains('open'));

  // The extension button with its badge.
  assert.equal(await page.$$eval('#actions button.action', nodes => nodes.length), 1);
  assert.equal(await page.textContent('#actions button.action .badge'), '7');
  assert.equal(await page.getAttribute('#actions button.action', 'title'), 'Test extension');
  await page.click('#actions button.action');
  const click = (await called(page, 'actionClick'))[0];
  assert.equal(click[1], 'abcdefgh');
  assert.ok(click[2].width > 0 && click[2].x > 600, 'the button is at the right of the toolbar');
  await emit(page, 'extensions', 'actions', {});

  // The button of a Chrome Web Store page, in the states the main process reports.
  assert.equal(await page.$('#storeInstall'), null);
  await page.evaluate(() => window.setStorePage({ state: 'add' }));
  await emit(page, 'extensions', 'changed', {});
  await page.waitForSelector('#storeInstall');
  assert.equal(await page.textContent('#storeInstall'), 'Add to browser');
  await page.click('#storeInstall');
  assert.equal((await called(page, 'storeInstall')).length, 1);
  await page.evaluate(() => window.setStorePage({ state: 'added' }));
  await emit(page, 'extensions', 'changed', {});
  await page.waitForSelector('#storeInstall[data-state="added"][disabled]');
  await page.evaluate(() => window.setStorePage(null));
  await emit(page, 'extensions', 'changed', {});
  await page.waitForSelector('#storeInstall', { state: 'detached' });

  // The layout: the UI is 80px tall and nothing scrolls sideways.
  const layout = await page.evaluate(() => ({ strip: document.getElementById('strip').getBoundingClientRect().height, toolbar: document.getElementById('toolbar').getBoundingClientRect().height, wide: document.documentElement.scrollWidth > innerWidth }));
  assert.deepEqual(layout, { strip: 40, toolbar: 40, wide: false });

  if (SHOT) {
    await emit(page, 'page', 'zoom', { percent: 150 });
    await emit(page, 'page', 'bookmarksBar', { visible: true });
    await page.waitForSelector('#bookmarks');
    await page.evaluate(() => { const body = document.createElement('div'); body.style.cssText = 'position:fixed;top:112px;left:0;right:0;bottom:0;background:#fff;color:#222;font:16px system-ui;padding:32px'; body.textContent = 'The page of the active tab is drawn here by the main process (a WebContentsView).'; document.body.append(body); });
    await page.screenshot({ path: SHOT });
  }
  await context.close();
  assert.deepEqual(errors, []);
});

// The bookmarks of the bar (item 1.5): bookmarks open in the tab in front, a folder and "Other bookmarks" open the manager in a new tab.
test('the bookmarks of the bar', { skip: SKIP }, async () => {
  const second = await open(browser, { bookmarks: true });
  await emit(second.page, 'page', 'bookmarksBar', { visible: true });
  await second.page.waitForSelector('#bookmarks .bookmark');
  assert.deepEqual(await second.page.$$eval('#bookmarks .bookmark', nodes => nodes.map(node => node.textContent)), ['Docs', 'Work', 'Mail']);
  // The stored icon instead of the star; the others keep their glyph.
  await second.page.waitForSelector('#bookmarks .bookmark[data-id="b1"] img[src^="data:image/"]');
  assert.equal(await second.page.$$eval('#bookmarks .bookmark img', nodes => nodes.length), 1);
  // A site's icon has the light outline that keeps a dark one visible.
  assert.match(await second.page.$eval('#bookmarks .bookmark img', node => getComputedStyle(node).filter), /^drop-shadow\(/);
  await second.page.click('#bookmarks .bookmark >> nth=2');
  assert.deepEqual((await called(second.page, 'navigate'))[0], ['navigate', 1, 'https://mail.test/']);
  // A folder's button says when the pointer is on it, leaves it or presses it; a bookmark says that the pointer is on a plain button.
  await second.page.hover('#bookmarks .bookmark.folder');
  let [, source, anchor, how] = (await called(second.page, 'treeEnter')).pop();
  assert.deepEqual([source, how], [{ folder: 'f1' }, 'hover']);
  assert.ok(anchor.width > 0 && anchor.height > 0, 'the button\'s rectangle');
  await second.page.click('#bookmarks .bookmark.folder');
  assert.equal((await called(second.page, 'treeEnter')).pop()[3], 'click');
  await second.page.hover('#otherBookmarks');
  assert.deepEqual((await called(second.page, 'treeLeave')).pop(), ['treeLeave', false]);
  assert.deepEqual((await called(second.page, 'treeEnter')).pop()[1], { folder: 'other' });
  await second.page.hover('#bookmarks .bookmark >> nth=0');
  assert.deepEqual((await called(second.page, 'treeLeave')).pop(), ['treeLeave', true]);
  // While a tree is open its button looks pressed, and a press elsewhere in this page closes it; a press on a button with a tree does not.
  await emit(second.page, 'page', 'bubble', { kind: 'bookmarkTree', source: 'f1' });
  await second.page.waitForSelector('#bookmarks .bookmark.folder[aria-expanded="true"]');
  await clear(second.page);
  await second.page.click('#otherBookmarks');
  assert.deepEqual(await called(second.page, 'bubbleClose'), []);
  await second.page.click('#toolbar', { position: { x: 4, y: 4 } });
  assert.deepEqual(await called(second.page, 'bubbleClose'), [['bubbleClose', 'outside']]);
  await emit(second.page, 'page', 'bubble', { kind: null });
  // A right click asks for the item's menu (or the bar's), a right click on a tab for the tab's.
  await second.page.click('#bookmarks .bookmark >> nth=0', { button: 'right' });
  assert.equal((await called(second.page, 'bookmarkItem')).pop()[1], 'b1');
  await second.page.click('.tab[data-tab-id="2"]', { button: 'right' });
  assert.deepEqual((await called(second.page, 'tabMenu')).pop(), ['tabMenu', 2]);
  // A menu's Delete: the bar offers Undo, which restores.
  await emit(second.page, 'page', 'bookmarkDeleted', { ids: ['b1'], title: 'Docs' });
  await second.page.click('#undoDelete');
  assert.deepEqual((await called(second.page, 'restore')).pop(), ['restore', ['b1']]);
  await second.page.click('#bookmarks .bookmark >> nth=0', { button: 'middle' });
  assert.deepEqual((await called(second.page, 'create')).pop(), ['create', 'https://docs.test/']);
  assert.deepEqual(second.errors, []);
  await second.context.close();
});

// The Chinese UI: the texts of the controls come from the project's dictionary.
test('Restart to Update: a button of the toolbar only while a version waits', { skip: SKIP }, async () => {
  const { page, context, errors } = await open(browser);
  assert.equal(await page.locator('#restartToUpdate').count(), 0);
  await emit(page, 'page', 'update', { version: '9.9.9' });
  await page.click('#restartToUpdate');
  assert.equal((await called(page, 'restartToUpdate')).length, 1);
  await emit(page, 'page', 'update', { version: '' });
  await page.waitForFunction(() => !document.querySelector('#restartToUpdate'));
  assert.deepEqual(errors, []);
  await context.close();
});

test('the Chinese texts of the chrome UI', { skip: SKIP }, async () => {
  const zh = await open(browser, { lang: 'zh' });
  await zh.page.waitForFunction(() => document.getElementById('forward') && document.getElementById('forward').getAttribute('aria-label') === '\u524d\u8fdb');
  assert.equal(await zh.page.getAttribute('#address', 'placeholder'), '\u641c\u7d22\u6216\u8f93\u5165\u7f51\u5740');
  await zh.context.close();
});

test('the toolbar and tab strip of a private window: the tint, the chip, no extension, store or session buttons', { skip: SKIP }, async () => {
  const { page, context, errors } = await open(browser, { privateWindow: true });
  await page.waitForSelector('#privateChip');
  assert.equal((await page.textContent('#privateChip')).trim(), 'Private');
  assert.deepEqual(await page.$$eval('.tab .title', nodes => nodes.map(node => node.textContent)), ['New private tab', 'Example']);
  assert.equal(await page.$$eval('.tab .privateTabIcon', nodes => nodes.length), 1);
  const colour = selector => page.$eval(selector, node => getComputedStyle(node).backgroundColor);
  assert.equal(await colour('#strip'), 'rgb(42, 27, 61)');
  assert.equal(await colour('.tab.active'), 'rgb(50, 34, 74)');
  assert.equal(await colour('#toolbar'), 'rgb(50, 34, 74)');
  assert.equal(await page.$$eval('#sessionPanelToggle, #storeButton, [data-extension-id]', nodes => nodes.length), 0);
  assert.equal(await page.$$eval('#toolbar [aria-label="Test extension"], #toolbar [title="Test extension"]', nodes => nodes.length), 0);
  assert.deepEqual(await called(page, 'gate'), []);
  const chip = await page.locator('#privateChip').boundingBox();
  assert.ok(chip.x + chip.width <= 1280 && chip.x > 1100, JSON.stringify(chip));
  if (SHOT) await page.screenshot({ path: SHOT.replace(/\.png$/, '-private.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

for (const lang of ['en', 'zh']) test(`the list of sessions of the session panel tells sessions of one task apart (${lang})`, { skip: SKIP }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOT ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fakeBrowser, { lang });
  await page.addInitScript(() => {
    const of = (key, name, state, minutes, task = 'SELF-ONCALL') => ({ key, name, task_title: task, agent: 'claude', state, last_browser_at: minutes === null ? null : Date.now() - minutes * 60000 });
    const sessions = [of('a', 'Alert triage', 'running', 3), of('b', 'Claude', 'idle', null), of('c', 'Claude', 'idle', null),
      of('d', 'Weekly report for the on-call rotation and its open items', 'waiting', 180), of('e', '', 'done', 2880, 'A task with a very long title that cannot fit into one line of the panel')];
    window.tagentBrowser.gate = {
      on: () => () => {},
      state: () => Promise.resolve({ view: { tabId: 1, controlled: false, handable: true }, panelOpen: true, canAsk: true }),
      action: () => Promise.resolve({ ok: true, sessions }),
    };
  });
  await page.goto(PAGE);
  await page.waitForSelector('.handOver');
  const texts = selector => page.$$eval(selector, nodes => nodes.map(node => node.textContent));
  assert.deepEqual(await texts('.handOver .sessionName'), ['Alert triage', 'Claude', 'Claude', 'Weekly report for the on-call rotation and its open items', 'Claude']);
  assert.deepEqual(await texts('.handOver .sessionNumber'), ['(1)', '(2)']);
  const words = lang === 'zh'
    ? { states: ['\u8fd0\u884c\u4e2d', '\u7a7a\u95f2', '\u7a7a\u95f2', '\u7b49\u5f85', '\u5df2\u5b8c\u6210'], used: '\u4e0a\u6b21\u4f7f\u7528\uff1a3 \u5206\u949f\u524d' }
    : { states: ['running', 'idle', 'idle', 'waiting', 'done'], used: 'last used 3 min ago' };
  await page.waitForFunction(used => document.querySelector('.handOver .sessionUsed').textContent === used, words.used);
  assert.deepEqual(await texts('.handOver .sessionState'), words.states);
  const title = (await page.getAttribute('.handOver[data-key="a"]', 'title')).replace(/\u2063/g, '');
  assert.equal(title, `Alert triage \u00b7 SELF-ONCALL \u00b7 Claude \u00b7 ${words.states[0]} \u00b7 ${words.used}`);
  // One line each, and the state inside its row also beside a long task title.
  const boxes = await page.$$eval('.handOver', nodes => nodes.map(node => ({
    height: node.getBoundingClientRect().height, right: node.getBoundingClientRect().right, state: node.querySelector('.sessionState').getBoundingClientRect().right,
  })));
  for (const box of boxes) assert.ok(box.height <= 56 && box.state <= box.right, JSON.stringify(box));
  if (SHOT) await page.screenshot({ path: SHOT.replace(/\.png$/, `-sessions-${lang}.png`) });
  assert.deepEqual(errors, []);
  await context.close();
});

// ---- The bubble over a page (ui/dist/bubble.html; main/bubbles.js) ----

const BUBBLE = `file://${path.resolve(__dirname, '..', 'ui', 'dist', 'bubble.html')}`;

// The fake of window.tagentBrowser of main/bubble-preload.js; window.__show(state) sends the bubble what to draw, as the main process does.
function fakeBubble({ lang }) {
  if (lang) { try { localStorage.setItem('ta-lang', lang); } catch { /* blocked */ } }
  const calls = [];
  const listeners = new Set();
  window.__calls = calls;
  window.__show = state => listeners.forEach(callback => callback(state));
  const rec = name => (...args) => { calls.push([name, ...args]); return Promise.resolve(true); };
  window.tagentBrowser = {
    bubble: { state: () => Promise.resolve(null), on: callback => { listeners.add(callback); return () => listeners.delete(callback); }, size: rec('size'), draft: rec('draft'), close: rec('close') },
    bookmarks: { update: rec('update'), move: rec('move'), remove: rec('remove') },
    site: { set: rec('set'), remove: rec('removeSite'), settings: rec('settings') },
    tabs: { go: rec('tabGo'), close: rec('tabClose'), reopen: rec('tabReopen') },
    suggestions: { pick: rec('pick'), hover: rec('hover') },
    tree: { pointer: rec('pointer'), open: rec('treeOpen'), openAll: rec('treeOpenAll') },
    menus: { bookmarkItem: rec('itemMenu') },
  };
}

async function openBubble(browser, state, options = {}) {
  const context = await browser.newContext({ viewport: { width: 374, height: 600 }, deviceScaleFactor: SHOT ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(fakeBubble, options);
  await page.goto(BUBBLE);
  await page.waitForFunction(() => typeof window.__show === 'function');
  let opening = 0;
  const show = async next => {
    opening += 1;
    const message = { opening, ...next, shown: false };
    await page.evaluate(value => window.__show(value), message);
    await page.waitForSelector(`#bubble[data-kind="${next.kind}"]`);
    await page.waitForFunction(n => window.__calls.some(call => call[0] === 'size' && call[1] === n), opening);
    await page.evaluate(value => window.__show(value), { ...message, shown: true });
    await page.waitForFunction(() => document.querySelector('#bubble').contains(document.activeElement));
    await clear(page);
  };
  await show(state);
  return { page, context, errors, show };
}

const INFO = { kind: 'pageInfo', data: { host: 'acme.test', origin: 'https://acme.test', connection: 'secure', warningPage: false, cookies: 14, private: false, permissions: [{ kind: 'camera', value: 'allow' }, { kind: 'notifications', value: 'block' }] } };
const BOOKMARK = { kind: 'bookmark', data: { id: 'bk_1', title: 'Invoices', parentId: 'bar', added: true, private: false, folders: [{ id: 'bar', title: 'Bookmarks bar', depth: 0 }, { id: 'w', title: 'Work', depth: 1 }, { id: 'other', title: 'Other bookmarks', depth: 0 }] } };

test('the page info bubble: the connection, the permissions, the cookies, Site settings, the size report, Escape and Tab', { skip: SKIP }, async () => {
  const { page, context, errors, show } = await openBubble(browser, INFO);
  const text = selector => page.textContent(selector);
  assert.equal(await text('#bubbleTitle'), 'acme.test');
  assert.match(await text('#connection'), /Connection is secure.*What you send to this site is private on the way\./);
  assert.equal(await text('#cookieCount'), '14 cookies in use');
  assert.deepEqual(await page.$$eval('.permission', rows => rows.map(row => [row.dataset.kind, row.querySelector('p').textContent, row.querySelector('select').value])),
    [['camera', 'Camera', 'allow'], ['notifications', 'Notifications', 'block']]);
  if (SHOT) await page.screenshot({ path: SHOT.replace(/\.png$/, '-page-info.png') });

  // The size report is the natural height of the box.
  await show(INFO);
  const sized = await page.evaluate(() => document.querySelector('#pageInfo').offsetHeight);
  assert.ok(sized > 150 && sized < 600, String(sized));
  await page.selectOption('.permission[data-kind="camera"] select', 'block');
  assert.deepEqual((await called(page, 'set'))[0], ['set', 'https://acme.test', 'camera', 'block']);
  await page.click('#siteSettings');
  assert.equal((await called(page, 'settings')).length, 1);
  await page.click('#bubbleClose');
  assert.deepEqual((await called(page, 'close'))[0], ['close', 'button']);

  // Tab stays inside the box.
  await clear(page);
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.querySelector('#bubble').contains(document.activeElement)), `Tab ${i}`);
  }
  await page.keyboard.press('Escape');
  assert.deepEqual((await called(page, 'close'))[0], ['close', 'escape']);
  // The transparent margin lies over what is behind: a press there is a click outside.
  await clear(page);
  await page.mouse.click(3, 3);
  assert.deepEqual((await called(page, 'close'))[0], ['close', 'outside']);

  await page.click('#resetPermissions');
  assert.deepEqual((await called(page, 'removeSite'))[0], ['removeSite', 'https://acme.test']);
  await page.waitForSelector('#noPermissions');
  assert.equal(await text('#noPermissions'), 'This site has asked for nothing yet.');

  await show({ kind: 'pageInfo', data: { ...INFO.data, connection: 'insecure', cookies: 1, permissions: [] } });
  assert.match(await text('#connection'), /Connection is not secure.*Do not type passwords or card numbers on this site\. Others on the network can read what you send\./);
  assert.equal(await text('#cookieCount'), '1 cookie in use');
  await show({ kind: 'pageInfo', data: { ...INFO.data, connection: 'certificate', cookies: 0, private: true } });
  assert.match(await text('#connection'), /Certificate problem.*You chose to open this site although its certificate could not be checked\./);
  assert.equal(await text('#cookieCount'), 'No cookies in use');
  assert.equal(await page.$('#siteSettings'), null, 'not in a private window');
  assert.deepEqual(errors, []);
  await context.close();
});

test('the bookmark bubble: the name selected, the folders, Done, Return, Remove, Escape', { skip: SKIP }, async () => {
  const { page, context, errors, show } = await openBubble(browser, BOOKMARK);
  assert.equal(await page.textContent('#bubbleTitle'), 'Bookmark added');
  assert.equal(await page.inputValue('#bookmarkName'), 'Invoices');
  await show(BOOKMARK);
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.activeElement.selectionStart, document.activeElement.selectionEnd]), ['bookmarkName', 0, 8]);
  assert.deepEqual(await page.$$eval('#bookmarkFolder option', nodes => nodes.map(node => node.textContent.replace(/\u00a0/g, '.'))), ['Bookmarks bar', '....Work', 'Other bookmarks']);
  if (SHOT) await page.screenshot({ path: SHOT.replace(/\.png$/, '-bookmark.png') });

  // Typing writes nothing: only the draft is told. Done saves the name and the folder.
  await page.keyboard.type('Bills');
  await page.selectOption('#bookmarkFolder', 'w');
  assert.equal((await called(page, 'update')).length + (await called(page, 'move')).length, 0);
  assert.deepEqual((await called(page, 'draft')).at(-1)[2], { title: 'Bills', parentId: 'w' });
  await page.click('#bookmarkDone');
  await page.waitForFunction(() => window.__calls.some(call => call[0] === 'close'));
  assert.deepEqual((await calls(page)).filter(call => ['update', 'move', 'close'].includes(call[0])), [['update', 'bk_1', { title: 'Bills' }], ['move', 'bk_1', { parentId: 'w' }], ['close', 'done']]);

  // Return in the name does the same; an unchanged bookmark is not written.
  await show({ kind: 'bookmark', data: { ...BOOKMARK.data, added: false } });
  assert.equal(await page.textContent('#bubbleTitle'), 'Edit bookmark');
  await page.press('#bookmarkName', 'Enter');
  await page.waitForFunction(() => window.__calls.some(call => call[0] === 'close'));
  assert.deepEqual(await calls(page), [['close', 'done']]);

  await show(BOOKMARK);
  await page.click('#bookmarkRemove');
  await page.waitForFunction(() => window.__calls.some(call => call[0] === 'close'));
  assert.deepEqual((await calls(page)).filter(call => call[0] !== 'size'), [['remove', 'bk_1'], ['close', 'remove']]);

  await show(BOOKMARK);
  await page.keyboard.type('x');
  await page.keyboard.press('Escape');
  assert.deepEqual((await calls(page)).filter(call => ['update', 'move', 'close'].includes(call[0])), [['close', 'escape']]);
  assert.deepEqual(errors, []);
  await context.close();
});

const tabRow = (id, windowId, title, url, more = {}) => ({ id, windowId, title, url, favicon: null, audible: false, muted: false, agent: false, ...more });
const TABS = { kind: 'tabSearch', data: { private: false, windowId: 1, now: 10_000_000, tabs: [
  tabRow(1, 1, 'Invoices', 'https://acme.test/invoices'), tabRow(2, 1, 'Release notes', 'https://notes.test/', { audible: true, agent: true }), tabRow(9, 4, 'Mail', 'https://mail.test/'),
], closed: [{ key: 3, title: 'Status', url: 'https://status.acme.test/', at: 10_000_000 - 4 * 60_000 }] } };

test('tab search: the rows, typing filters them, the arrows and Return pick, the button closes a tab, Escape closes', { skip: SKIP }, async () => {
  const { page, context, errors, show } = await openBubble(browser, TABS);
  const titles = () => page.$$eval('.tabRowTitle', nodes => nodes.map(node => node.textContent));
  const selected = () => page.textContent('.tabRow[aria-selected="true"] .tabRowTitle');
  assert.equal(await page.evaluate(() => document.activeElement.closest('#tabQuery') !== null), true, 'the field has the keyboard');
  assert.deepEqual(await titles(), ['Invoices', 'Release notes', 'Mail', 'Status']);
  assert.deepEqual(await page.$$eval('#tabSearch h3', nodes => nodes.map(node => node.textContent)), ['Open tabs \u00b7 3', 'Recently closed']);
  assert.equal(await page.textContent('.tabRow[data-id="9"] .tabRowWindow'), 'Window 2');
  assert.equal(await page.textContent('.tabRow.closed .ago'), '4 min ago');
  assert.equal(await page.$$eval('.tabRow[data-id="2"] .agent-dot, .tabRow[data-id="2"] .sound[data-state="audible"]', nodes => nodes.length), 2);
  assert.equal(await selected(), 'Invoices');
  await page.keyboard.press('ArrowUp'); // wraps to the closed one
  assert.equal(await selected(), 'Status');
  await page.keyboard.press('Enter');
  assert.deepEqual((await called(page, 'tabReopen')).pop(), ['tabReopen', 3]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual((await called(page, 'tabGo')).pop(), ['tabGo', 1, 2]);
  await page.hover('.tabRow[data-id="9"]');
  await page.click('.tabRow[data-id="9"] .tabRowClose');
  assert.deepEqual((await called(page, 'tabClose')).pop(), ['tabClose', 4, 9]);
  assert.equal((await called(page, 'tabGo')).length, 1, 'the close button does not go there');
  assert.equal(await page.evaluate(() => document.activeElement.closest('#tabQuery') !== null), true);
  await page.click('.tabRow[data-id="1"]');
  assert.deepEqual((await called(page, 'tabGo')).pop(), ['tabGo', 1, 1]);
  await page.fill('#tabQuery', 'ACME');
  assert.deepEqual(await titles(), ['Invoices', 'Status']);
  assert.equal(await selected(), 'Invoices');
  await page.fill('#tabQuery', 'nothing like it');
  await page.waitForSelector('#noTabs');
  assert.equal(await page.textContent('#noTabs'), 'No tabs match');
  if (SHOT) { await page.fill('#tabQuery', ''); await page.screenshot({ path: SHOT.replace(/\.png$/, '-tab-search.png') }); }
  await page.keyboard.press('Escape');
  assert.deepEqual((await called(page, 'close')).pop(), ['close', 'escape']);
  // A private window's list has no closed tabs.
  await show({ kind: 'tabSearch', data: { ...TABS.data, private: true, closed: [] } });
  assert.equal((await page.$$('.tabRow.closed')).length, 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the address field\'s list in the bubble: the rows, the highlight, a press picks, the pointer says where it is, the keyboard is not taken', { skip: SKIP }, async () => {
  const context = await browser.newContext({ viewport: { width: 824, height: 200 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fakeBubble, {});
  await page.goto(BUBBLE);
  await page.waitForFunction(() => typeof window.__show === 'function');
  const data = { private: false, highlight: -1, rows: [{ kind: 'bookmark', title: 'Invoices', url: 'https://acme.test/invoices' }, { kind: 'history', title: '', url: 'https://hist.test/two' }, { kind: 'search', title: 'acme pay', url: 'https://search.test/?q=acme+pay' }] };
  const show = next => page.evaluate(value => window.__show(value), { opening: 1, kind: 'suggestions', data: next, shown: true });
  await show(data);
  await page.waitForSelector('#suggestions .suggestion');
  assert.deepEqual(await page.$$eval('.suggestionTitle', nodes => nodes.map(node => node.textContent)), ['Invoices', 'https://hist.test/two', 'acme pay']);
  assert.deepEqual(await page.$$eval('.suggestionUrl', nodes => nodes.map(node => node.textContent)), ['https://acme.test/invoices', 'https://hist.test/two']);
  const box = await page.locator('#bubble').boundingBox();
  assert.deepEqual([box.x, box.y, box.width], [12, 0, 800], 'no room above: the list hangs from the field');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('bubble')).borderRadius), '0px 0px 8px 8px');
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'nothing is focused');
  await page.waitForFunction(() => window.__calls.some(call => call[0] === 'size'));
  await show({ ...data, highlight: 1 });
  await page.waitForSelector('.suggestion.highlight:nth-child(2)[aria-selected="true"]');
  await clear(page);
  await page.hover('.suggestion >> nth=2');
  assert.deepEqual((await called(page, 'hover')).pop(), ['hover', 2]);
  await page.locator('.suggestion >> nth=0').dispatchEvent('mousedown', { button: 2 });
  assert.equal((await called(page, 'pick')).length, 0, 'not the right button');
  await page.locator('.suggestion >> nth=0').dispatchEvent('mousedown', { button: 0 });
  assert.deepEqual((await called(page, 'pick')).pop(), ['pick', 'https://acme.test/invoices']);
  if (SHOT) await page.screenshot({ path: SHOT.replace(/\.png$/, '-suggestions.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

test('the Chinese texts of the bubbles', { skip: SKIP }, async () => {
  const { page, context, show } = await openBubble(browser, INFO, { lang: 'zh' });
  await page.waitForFunction(() => document.querySelector('#connection').textContent.includes('\u8fde\u63a5\u662f\u5b89\u5168\u7684'));
  const body = () => page.textContent('#bubble');
  for (const part of ['\u6743\u9650', '\u6444\u50cf\u5934', '\u5141\u8bb8', '\u963b\u6b62', '\u91cd\u7f6e\u6743\u9650', 'Cookie \u548c\u7f51\u7ad9\u6570\u636e', '14 \u4e2a Cookie \u4f7f\u7528\u4e2d', '\u7f51\u7ad9\u8bbe\u7f6e']) {
    assert.ok((await body()).includes(part), part);
  }
  if (SHOT) await page.screenshot({ path: SHOT.replace(/\.png$/, '-page-info-zh.png') });
  await show(TABS);
  await page.waitForFunction(() => document.querySelector('#tabSearch h3').textContent.startsWith('\u6253\u5f00'));
  for (const part of ['\u6253\u5f00\u7684\u6807\u7b7e\u9875 \u00b7 3', '\u6700\u8fd1\u5173\u95ed', '\u7a97\u53e3 2', '4 \u5206\u949f\u524d']) assert.ok((await body()).includes(part), part);
  assert.equal(await page.getAttribute('#tabQuery', 'placeholder'), '\u641c\u7d22\u6807\u7b7e\u9875');
  await show(BOOKMARK);
  await page.waitForFunction(() => document.querySelector('#bubbleTitle').textContent === '\u5df2\u6dfb\u52a0\u4e66\u7b7e');
  for (const part of ['\u540d\u79f0', '\u6587\u4ef6\u5939', '\u4e66\u7b7e\u680f', '\u5176\u4ed6\u4e66\u7b7e', '\u79fb\u9664', '\u5b8c\u6210', 'Work']) assert.ok((await body()).includes(part), part);
  await context.close();
});

const TREE = {
  kind: 'bookmarkTree',
  data: {
    key: 'w', left: 40, keys: false, private: false, icons: ['data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='],
    folder: { id: 'w', count: 2 },
    rows: [
      { id: 'a', kind: 'bookmark', title: 'Acme invoices with a very long name that does not fit in one column of the tree at all', url: 'https://acme.test/invoices', icon: 0 },
      { id: 's', kind: 'folder', title: 'Sub', count: 1, children: [{ id: 'b', kind: 'bookmark', title: 'Inner', url: 'https://inner.test/' }] },
      { id: 'e', kind: 'folder', title: 'Nothing', count: 0, children: [] },
    ],
  },
};

test('the folder tree: columns for the folders the pointer rests on, what a row asks for, and where the pointer is', { skip: SKIP }, async () => {
  const context = await browser.newContext({ viewport: { width: 900, height: 500 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fakeBubble, {});
  await page.goto(BUBBLE);
  await page.waitForFunction(() => typeof window.__show === 'function');
  await page.evaluate(value => window.__show(value), { opening: 1, shown: true, ...TREE });
  await page.waitForSelector('#bookmarkTree .treeColumn');
  assert.deepEqual((await called(page, 'size'))[0], ['size', 1, 1]);
  assert.deepEqual(await page.$$eval('.treeColumn [role="menuitem"]', nodes => nodes.map(node => node.textContent)), ['Open All (2)', TREE.data.rows[0].title, 'Sub', 'Nothing']);
  const column = await page.locator('.treeColumn').first().boundingBox();
  assert.deepEqual([column.x, column.y, column.width], [40, 0, 260]);
  assert.equal((await page.locator('.treeRow').first().boundingBox()).height, 26);
  // A long title is cut and has a tooltip.
  assert.equal(await page.$eval('.treeRow .treeTitle', node => node.scrollWidth > node.clientWidth), true);
  assert.match(await page.getAttribute('.treeRow[data-id="a"]', 'title'), /does not fit[^\n]*\nhttps:\/\/acme\.test\/invoices$/);

  await page.hover('.treeRow[data-id="s"]');
  await page.waitForSelector('.treeColumn[data-level="1"] .treeRow[data-id="b"]');
  const child = await page.locator('.treeColumn[data-level="1"]').boundingBox();
  assert.equal(child.x, 300, 'beside its column');
  assert.ok((await called(page, 'pointer')).some(call => call[1] === 'column'));
  // Another row closes the deeper column, but only after a moment: the way to it may cross rows.
  await page.hover('.treeRow[data-id="a"]');
  await page.waitForTimeout(60);
  assert.equal(await page.locator('.treeColumn').count(), 2);
  await page.hover('.treeRow[data-id="b"]');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.treeColumn').count(), 2, 'the column that was reached stays');
  await page.hover('.treeRow[data-id="e"]');
  await page.waitForSelector('.treeColumn[data-level="1"] .treeEmpty');
  assert.equal(await page.textContent('.treeEmpty'), '(empty)');
  assert.equal(await page.locator('.treeColumn[data-level="1"] .treeAll').isDisabled(), true);

  await clear(page);
  await page.click('.treeRow[data-id="a"]');
  await page.click('.treeRow[data-id="a"]', { modifiers: ['Meta'] });
  await page.click('.treeRow[data-id="a"]', { button: 'middle' });
  assert.deepEqual(await called(page, 'treeOpen'), [['treeOpen', 'a', false], ['treeOpen', 'a', true], ['treeOpen', 'a', true]]);
  await page.click('.treeColumn[data-level="0"] .treeAll');
  assert.deepEqual(await called(page, 'treeOpenAll'), [['treeOpenAll', 'w']]);
  await page.click('.treeRow[data-id="a"]', { button: 'right' });
  assert.equal((await called(page, 'itemMenu')).pop()[1], 'a');
  await page.mouse.move(800, 400);
  await page.waitForFunction(() => window.__calls.some(call => call[0] === 'pointer' && call[1] === 'outside'));
  await page.mouse.click(800, 400);
  assert.deepEqual((await called(page, 'close')).pop(), ['close', 'outside']);
  await page.keyboard.press('Escape');
  assert.deepEqual((await called(page, 'close')).pop(), ['close', 'escape']);

  // No room on the right: the child column goes to the left.
  await page.evaluate(value => window.__show(value), { opening: 2, shown: true, ...TREE, data: { ...TREE.data, left: 880 } });
  await page.waitForSelector('#bookmarkTree .treeColumn[data-level="0"]');
  await page.hover('.treeRow[data-id="s"]');
  await page.waitForSelector('.treeColumn[data-level="1"]');
  const flipped = await page.evaluate(() => [...document.querySelectorAll('.treeColumn')].map(node => node.getBoundingClientRect().x));
  assert.deepEqual(flipped, [900 - 260 - 4, 900 - 520 - 4]);
  assert.deepEqual(errors, []);
  await context.close();
});
