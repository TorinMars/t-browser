// The rename of the installed bundle after an update from 3.9.5 or older (main/rename-bundle.js): when it starts, and the shell helper on
// folders of a temporary directory with a fake opener.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { renameLegacyBundle, RENAME_SCRIPT, BUNDLE_ID, MARKER } = require('../main/rename-bundle');

function fixture(folder = 'Applications') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-rename-')));
  const apps = path.join(dir, folder);
  const bundle = path.join(apps, 'T-Agent Browser.app');
  fs.mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Contents', 'mark'), 'new');
  const started = [];
  const options = (extra = {}) => ({
    execPath: path.join(bundle, 'Contents', 'MacOS', 'T-Browser'), isPackaged: true, version: '4.0.0', userData: path.join(dir, 'profile'), pid: 4242,
    bundleId: () => BUNDLE_ID, startHelper: args => started.push(args), ...extra,
  });
  return { dir, apps, bundle, target: path.join(apps, 'T-Browser.app'), started, options, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a packaged app at "T-Agent Browser.app" starts the rename, once for a version', () => {
  const fx = fixture();
  try {
    assert.equal(renameLegacyBundle(fx.options()), true);
    assert.deepEqual(fx.started[0].slice(0, 3), ['4242', fx.bundle, fx.target]);
    assert.ok(fs.existsSync(path.join(fx.dir, 'profile', MARKER)));
    assert.equal(renameLegacyBundle(fx.options()), false, 'a rename that failed is not tried at every start');
    assert.equal(renameLegacyBundle(fx.options({ version: '4.0.1' })), true);
  } finally { fx.cleanup(); }
});

test('no rename: not packaged, already renamed, a build output, a translocated copy, or another app has the new name', () => {
  const fx = fixture();
  const dist = fixture('dist');
  try {
    assert.equal(renameLegacyBundle(fx.options({ isPackaged: false })), false);
    assert.equal(renameLegacyBundle(fx.options({ execPath: path.join(fx.target, 'Contents', 'MacOS', 'T-Browser') })), false);
    assert.equal(renameLegacyBundle(dist.options()), false);
    assert.equal(renameLegacyBundle(fx.options({ execPath: '/private/var/folders/x/AppTranslocation/y/d/T-Agent Browser.app/Contents/MacOS/T-Browser' })), false);
    fs.mkdirSync(fx.target);
    assert.equal(renameLegacyBundle(fx.options({ bundleId: () => 'com.example.other' })), false);
    assert.equal(fx.started.length + dist.started.length, 0);
  } finally { fx.cleanup(); dist.cleanup(); }
});

test('the helper renames the bundle, replaces an older copy at the new name and opens it', { skip: process.platform !== 'darwin' && 'a macOS shell helper' }, () => {
  const fx = fixture();
  try {
    fs.mkdirSync(path.join(fx.target, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(fx.target, 'Contents', 'mark'), 'older');
    const opened = path.join(fx.dir, 'opened');
    const opener = path.join(fx.dir, 'open');
    fs.writeFileSync(opener, `#!/bin/sh\necho "$1" >>'${opened}'\n`, { mode: 0o755 });
    const run = () => childProcess.spawnSync('/bin/sh', ['-c', RENAME_SCRIPT, 'rename', '999999999', fx.bundle, fx.target, path.join(fx.apps, '.aside'), opener, '/usr/bin/true', '2']);
    assert.equal(run().status, 0);
    assert.deepEqual(fs.readdirSync(fx.apps), ['T-Browser.app']);
    assert.equal(fs.readFileSync(path.join(fx.target, 'Contents', 'mark'), 'utf8'), 'new');
    assert.equal(fs.readFileSync(opened, 'utf8'), `${fx.target}\n`);
    // Nothing to rename: the copy at the new name comes back and the old path is opened.
    assert.equal(run().status, 1);
    assert.deepEqual(fs.readdirSync(fx.apps), ['T-Browser.app']);
  } finally { fx.cleanup(); }
});
