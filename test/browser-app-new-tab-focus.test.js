// A newly opened empty tab leaves the keyboard to the address field (main/tabs.js, run here with a stand-in for Electron's views): its view
// does not take the focus when the New Tab page loads. A tab opened with an address or restored from a session keeps Electron's default.
// The real app: test/browser-app-new-tab-focus-electron.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

class Contents extends EventEmitter {
  constructor(options) {
    super();
    this.preferences = options.webPreferences;
    this.url = '';
    this.focused = 0;
    this.navigationHistory = { canGoBack: () => false, canGoForward: () => false, restore: async () => {} };
  }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  getURL() { return this.url; }
  setWindowOpenHandler() {}
  isDestroyed() { return false; }
  focus() { this.focused += 1; }
  close() {}
}

function loadTabs() {
  const electron = require.resolve('electron');
  const saved = require.cache[electron];
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { WebContentsView: class { constructor(options) { this.webContents = new Contents(options); } setBounds() {} setVisible() {} } } };
  delete require.cache[require.resolve('../main/tabs')];
  try { return require('../main/tabs').createTabs; } finally { if (saved) require.cache[electron] = saved; else delete require.cache[electron]; }
}

function makeTabs() {
  const createTabs = loadTabs();
  let next = 1;
  const window = { inFront: true, ui: 0 };
  const win = { isDestroyed: () => false, isFocused: () => window.inFront, webContents: { focus() { window.ui += 1; } }, contentView: { getBounds: () => ({ width: 800, height: 600 }), addChildView() {}, removeChildView() {} } };
  const tabs = createTabs({ win, session: {}, topInset: 80, emit: () => {}, allocateId: () => next++ });
  return { tabs, window, open: (input, options) => tabs.contentsFor(tabs.create(input, options).id) };
}

test('an empty tab leaves the keyboard to the UI, also while its page loads', () => {
  const { window, open } = makeTabs();
  const contents = open('');
  assert.equal(contents.preferences.focusOnNavigation, false);
  assert.equal(window.ui, 1);
  contents.emit('did-navigate'); // the New Tab page
  assert.equal(contents.focused, 0);
});

test('a tab with an address and a restored tab keep the default', () => {
  const { open } = makeTabs();
  for (const contents of [open('https://a.test/'), open('', { restored: true }), open('about:blank')]) {
    assert.equal('focusOnNavigation' in contents.preferences, false);
  }
});

test('the first page the person goes to from an empty tab takes the keyboard, in the window in front only', () => {
  const { window, open } = makeTabs();
  const contents = open('');
  contents.url = 'https://a.test/';
  window.inFront = false;
  contents.emit('did-navigate');
  assert.equal(contents.focused, 0);
  window.inFront = true;
  contents.emit('did-navigate');
  assert.equal(contents.focused, 1);
  open('https://b.test/');
  contents.emit('did-navigate'); // no longer the tab in front
  assert.equal(contents.focused, 1);
});
