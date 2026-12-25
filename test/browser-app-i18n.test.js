// T-Agent Browser: the app's own Chinese dictionary (i18n/zh.js) and its place in the built one (ui/dist/i18n.js). "Language" in
// docs/design/browser-app-shell.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { I18N_SOURCES } = require('../scripts/build-browser-ui');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const APP = 'i18n/zh.js';
const COPY = 'vendor/t-agent/public/js/i18n-zh-ui.js';

// The entries of i18n/zh.js, as given to I18n.add.
function appEntries() {
  const entries = [];
  vm.runInNewContext(read(APP), { I18n: { add: added => entries.push(...Object.entries(added)) } });
  return entries;
}

// The dictionary runtime of the given files, with Chinese chosen, read in a bare context as main/i18n.js does.
function chinese(...files) {
  const sandbox = { localStorage: { getItem: key => (key === 'ta-lang' ? 'zh' : null), setItem() {}, removeItem() {} } };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of files) vm.runInContext(read(file), sandbox);
  return sandbox.I18n;
}

test("the app's dictionary holds English keys with Chinese texts", () => {
  for (const [key, value] of appEntries()) {
    assert.equal(typeof key, 'string');
    assert.ok(key.trim(), 'a key is not empty');
    assert.equal(typeof value, 'string', key);
    assert.ok(value.trim(), `${key} has a text`);
  }
});

test("the built dictionary gives every text of the app's dictionary", () => {
  const I18n = chinese('ui/dist/i18n.js');
  // A number stands for each variable part.
  const fill = text => text.replace(/\{(\d+)\}/g, (all, n) => `7${n}`);
  for (const [key, value] of appEntries()) assert.equal(I18n.t(fill(key)), fill(value), key);
});

test("the app's entry wins over the same key of t-agent's copy, plain or with placeholders", () => {
  assert.equal(I18N_SOURCES.at(-1), APP);
  assert.ok(I18N_SOURCES.indexOf(APP) < I18N_SOURCES.indexOf(COPY));
  const I18n = chinese('vendor/t-agent/public/js/local-keys.js', 'vendor/t-agent/public/js/i18n.js');
  const app = { 'A key of both': 'app', '{1} of both': 'app {1}' };
  // The order of I18N_SOURCES: the app's file, t-agent's, the app's file again.
  I18n.add(app);
  I18n.add({ 'A key of both': 'copy', '{1} of both': 'copy {1}' });
  I18n.add(app);
  assert.equal(I18n.t('A key of both'), 'app');
  assert.equal(I18n.t('Five of both'), 'app Five');
});
