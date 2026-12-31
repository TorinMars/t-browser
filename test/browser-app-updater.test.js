// T-Browser, "Check for Updates…" (main/updater.js): the flow with a faked process runner and dialogs in temporary folders, and the swap
// helper run with /bin/sh on folders of the test. No network, no Electron, no real install folder. "Updating from the app" in
// docs/design/browser-app-updates.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const updater = require('../main/updater');
const { buildTemplate, flattenTemplate } = require('../main/menu');

const temporary = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-updater-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const bundle = (at, text) => {
  fs.mkdirSync(path.join(at, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(at, 'Contents', 'Info.plist'), text);
};
const textOf = at => fs.readFileSync(path.join(at, 'Contents', 'Info.plist'), 'utf8');
const AUTHORITY = `Authority=${updater.IDENTITY_NAME}\n`;

// A computer with an installed app of version 1.0.0 and an origin/main of `remote`.
function setup(t, { remote = '1.1.0', answers = [], node = true, git = true, buildFails = false, installedSigned = false, identity = true, builtSigned = installedSigned, packaged = true, gate = null, commandLineTools = true } = {}) {
  const root = temporary(t);
  const app = path.join(root, 'Applications', 'T-Browser.app');
  bundle(app, 'old');
  const home = path.join(root, 'home');
  const bin = path.join(home, '.nvm', 'versions', 'node', 'v24.1.0', 'bin');
  if (node) { fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, 'node'), ''); fs.writeFileSync(path.join(bin, 'npm'), ''); }
  const dir = path.join(root, 'updater');
  const source = path.join(dir, 'source');
  const built = path.join(source, 'dist', 'T-Browser.app');
  const calls = [];
  const asked = [];
  const helpers = [];
  const states = [];
  const shown = [];
  let quits = 0;
  // What the tests of the automatic update change while they run.
  const world = { auto: true, clock: 1_000_000_000, buildFails, remote };
  const quitHelpers = [];
  const timers = [];
  const ok = (stdout = '', stderr = '') => ({ error: null, stdout, stderr });
  const fail = stderr => ({ error: new Error('ended with code 1'), stdout: '', stderr });
  const run = async (file, args, options = {}) => {
    const name = path.basename(file);
    calls.push({ name, args, env: options.env, cwd: options.cwd, low: options.low });
    if (name === 'xcode-select') return commandLineTools ? ok('/tools\n') : fail('no tools');
    if (args[0] === '-ilc') return ok(`noise\0${updater.ENV_MARKER}\0PATH=/nowhere\0https_proxy=http://proxy.test:1\0SECRET=no\0`);
    if (name === 'git') {
      if (args[0] === '--version') return git ? ok('git version 2') : fail('no git');
      if (args[0] === 'clone') { fs.mkdirSync(path.join(args.at(-1), '.git'), { recursive: true }); return ok(); }
      if (args[0] === 'rev-parse') return ok('abc123\n');
      if (args[0] === 'show') return ok(JSON.stringify({ version: world.remote }));
      return ok();
    }
    if (name === 'node' && args[0] === '--version') return ok('v24.1.0\n');
    if (name === 'node') { if (gate) await gate; if (world.buildFails) return fail('codesign failed: no space left'); bundle(built, 'new'); return ok('Built'); }
    if (name === 'codesign') return ok('', (args.at(-1) === app ? installedSigned : builtSigned) ? AUTHORITY : 'Signature=adhoc\n');
    if (name === 'security') return ok(identity ? `  1) ${'A'.repeat(40)} "${updater.IDENTITY_NAME}"\n` : '     0 valid identities found\n');
    if (name === 'ditto') { fs.cpSync(args[0], args[1], { recursive: true }); return ok(); }
    return ok();
  };
  const make = (extra = {}) => updater.createUpdater({
    dir, home, run, env: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' },
    info: { version: '1.0.0', execPath: path.join(app, 'Contents', 'MacOS', 'T-Browser'), isPackaged: packaged, arch: 'arm64', pid: 4242 },
    dialogs: { ask: async question => { asked.push(question); return answers.shift() ?? 0; }, showLog: file => shown.push(file) },
    quit: () => { quits += 1; },
    changed: () => { if (instance) states.push(instance.state()); },
    startHelper: args => helpers.push(args),
    startQuitHelper: args => quitHelpers.push(args),
    automatic: () => world.auto,
    background: true,
    now: () => world.clock,
    timers: { set: (run, delay) => { timers.push({ run, delay }); return timers.length; }, clear: id => { timers[id - 1].cleared = true; } },
    ...extra,
  });
  let instance = null;
  instance = make();
  const readyApp = path.join(dir, 'ready', 'T-Browser.app');
  const ran = name => calls.filter(call => call.name === name);
  return { instance, make, world, readyApp, quitHelpers, timers, root, app, dir, built, calls, ran, asked, helpers, states, shown, quits: () => quits };
}

test('up to date: says so with the installed version, builds nothing', async t => {
  for (const remote of ['1.0.0', '0.9.9']) {
    const s = setup(t, { remote });
    await s.instance.check();
    assert.deepEqual(s.asked.map(question => question.message), ['You are up to date (1.0.0)']);
    assert.equal(s.ran('npm').length, 0);
    assert.equal(s.instance.state(), 'idle');
    assert.deepEqual(s.states, ['checking', 'idle']);
  }
});

test('newer: asks, builds in its own checkout, and on Restart and Update stages the bundle, starts the helper and quits', async t => {
  const s = setup(t, { answers: [1, 1] });
  await s.instance.check();
  assert.deepEqual(s.asked.map(question => [question.message, question.buttons]), [
    ['Version 1.1.0 is available', ['Cancel', 'Update']], ['Version 1.1.0 is ready', ['Later', 'Restart and Update']],
  ]);
  const clone = s.ran('git').find(call => call.args[0] === 'clone');
  assert.ok(clone.args.includes(updater.REPOSITORY));
  assert.deepEqual(s.ran('npm')[0].args, ['ci', '--include=dev']);
  assert.equal(s.ran('npm')[0].cwd, path.join(s.dir, 'source'));
  const build = s.ran('node').at(-1);
  assert.deepEqual(build.args, [path.join(s.dir, 'source', 'scripts', 'build-browser-app.js'), '--arch', 'arm64', '--for-updater']);
  // The login shell's proxy reaches the tools, its other variables do not.
  assert.equal(build.env.ELECTRON_GET_USE_PROXY, '1');
  assert.equal(build.env.GLOBAL_AGENT_HTTPS_PROXY, 'http://proxy.test:1');
  assert.equal(build.env.SECRET, undefined);
  assert.ok(build.env.PATH.startsWith(path.join(s.root, 'home', '.nvm', 'versions', 'node', 'v24.1.0', 'bin')));
  const [pid, dest, staged, old] = s.helpers[0];
  assert.deepEqual([pid, dest], ['4242', s.app]);
  assert.equal(path.dirname(staged), path.dirname(s.app));
  assert.equal(path.dirname(old), path.dirname(s.app));
  assert.equal(textOf(staged), 'new');
  assert.equal(textOf(s.app), 'old', 'the running app is not touched while it runs');
  assert.equal(s.quits(), 1);
  assert.deepEqual(s.states, ['checking', 'asking', 'updating', 'asking', 'idle']);
});

test('Cancel builds nothing; Later keeps the built version for the next check', async t => {
  const cancelled = setup(t, { answers: [0] });
  await cancelled.instance.check();
  assert.equal(cancelled.ran('npm').length, 0);

  const later = setup(t, { answers: [1, 0, 1] });
  await later.instance.check();
  assert.equal(later.helpers.length, 0);
  await later.instance.check();
  assert.equal(later.ran('npm').length, 1);
  assert.equal(later.asked.at(-1).message, 'Version 1.1.0 is ready');
  assert.equal(later.helpers.length, 1);
});

test('only one update at a time', async t => {
  const s = setup(t);
  await Promise.all([s.instance.check(), s.instance.check()]);
  assert.equal(s.asked.length, 1);
});

test('missing Git or Node: a dialog says what to install', async t => {
  const noGit = setup(t, { git: false });
  await noGit.instance.check();
  assert.equal(noGit.asked[0].message, 'Git is needed to update');
  assert.match(noGit.asked[0].detail, /xcode-select --install/);

  const noNode = setup(t, { node: false, answers: [1] });
  // Only the folders of the test count: a Node.js of this computer must not be found.
  const real = fs.existsSync;
  t.mock.method(fs, 'existsSync', file => (/\/(node|npm)$/.test(file) && !file.startsWith(noNode.root) ? false : real(file)));
  await noNode.instance.check();
  assert.equal(noNode.asked.at(-1).message, 'Node.js 24 or newer is needed to update');
  assert.equal(noNode.ran('npm').length, 0);
});

test('build failure: the dialog names the step and the log, the installed app stays', async t => {
  const s = setup(t, { buildFails: true, answers: [1, 1] });
  await s.instance.check();
  const failure = s.asked.at(-1);
  const log = path.join(s.dir, 'update.log');
  assert.equal(failure.message, 'The update failed');
  assert.match(failure.detail, /Building the app/);
  assert.match(failure.detail, /no space left/);
  assert.ok(failure.detail.includes(log));
  assert.deepEqual(s.shown, [log]);
  assert.match(fs.readFileSync(log, 'utf8'), /Failed: /);
  assert.equal(textOf(s.app), 'old');
  assert.equal(s.helpers.length, 0);
  assert.equal(s.quits(), 0);
  assert.equal(s.instance.state(), 'idle');
});

test('signing mismatch: an app signed with the local certificate is never replaced by an ad hoc one', async t => {
  const noIdentity = setup(t, { installedSigned: true, identity: false, answers: [1] });
  await noIdentity.instance.check();
  assert.equal(noIdentity.asked.at(-1).message, 'This update cannot be installed');
  assert.equal(noIdentity.ran('npm').length, 0);

  const adHocBuild = setup(t, { installedSigned: true, builtSigned: false, answers: [1, 1] });
  await adHocBuild.instance.check();
  assert.equal(adHocBuild.asked.at(-1).message, 'This update cannot be installed');
  assert.equal(adHocBuild.helpers.length, 0);
  assert.equal(textOf(adHocBuild.app), 'old');

  const signed = setup(t, { installedSigned: true, answers: [1, 1] });
  await signed.instance.check();
  assert.equal(signed.helpers.length, 1);
});

test('running from a checkout: says that updating works only in the installed app', async t => {
  const s = setup(t, { packaged: false });
  await s.instance.check();
  assert.equal(s.asked[0].message, 'Updating works only in the installed app');
  assert.equal(s.calls.length, 0);
});

test('the menu item follows the state', () => {
  const item = updateState => flattenTemplate(buildTemplate({ updateState })).find(entry => entry.id === 'checkForUpdates');
  assert.deepEqual([item('idle').label, item('idle').enabled], ['Check for Updates\u2026', undefined]);
  assert.deepEqual([item('checking').label, item('checking').enabled], ['Checking for Updates\u2026', false]);
  assert.deepEqual([item('updating').label, item('updating').enabled], ['Updating\u2026', false]);
  assert.equal(item('asking').enabled, false);
});

test('the certificate name is the one of the certificate script', () => {
  assert.equal(updater.IDENTITY_NAME, require('../scripts/browser-app-cert').IDENTITY_NAME);
});

// ---- the automatic update ----

const builds = s => s.ran('npm').length;

test('the schedule: a few minutes after the start, then every few hours; only in an installed app outside tests', async t => {
  const s = setup(t);
  s.instance.start();
  assert.deepEqual(s.timers.map(timer => timer.delay), [updater.START_DELAY]);
  await s.timers[0].run();
  assert.equal(builds(s), 1);
  assert.deepEqual(s.timers.map(timer => timer.delay), [updater.START_DELAY, updater.INTERVAL]);
  s.instance.stop();
  assert.equal(s.timers[1].cleared, true);

  for (const options of [{ setup: { packaged: false } }, { extra: { background: false } }]) {
    const other = setup(t, options.setup);
    const instance = options.extra ? other.make(options.extra) : other.instance;
    instance.start();
    await instance.auto();
    assert.equal(other.timers.length, 0);
    assert.equal(other.calls.length, 0);
    assert.equal(instance.applyOnQuit(), false);
  }
});

test('automatic: builds without a word, at low priority, and leaves the running app alone', async t => {
  const s = setup(t);
  await s.instance.auto();
  assert.deepEqual(s.asked, []);
  assert.deepEqual(s.states, ['checking', 'updating', 'idle']);
  assert.equal(s.instance.waiting(), '1.1.0');
  assert.equal(textOf(s.readyApp), 'new');
  assert.equal(textOf(s.app), 'old');
  assert.equal(s.helpers.length + s.quitHelpers.length + s.quits(), 0);
  assert.deepEqual(s.calls.filter(call => call.low).map(call => call.name), ['git', 'npm', 'node']);
  // The same version is not built again.
  await s.instance.auto();
  assert.equal(builds(s), 1);
});

test('automatic off: nothing is checked, offered or applied', async t => {
  const s = setup(t);
  s.world.auto = false;
  await s.instance.auto();
  assert.equal(s.calls.length, 0);
  s.world.auto = true;
  await s.instance.auto();
  s.world.auto = false;
  assert.equal(s.instance.waiting(), '');
  assert.equal(s.instance.applyOnQuit(), false);
  assert.equal(s.quitHelpers.length, 0);
});

test('Restart to Update: stages the waiting version, starts the helper that reopens, and quits', async t => {
  const s = setup(t);
  await s.instance.auto();
  await s.instance.restartNow();
  const [pid, dest, staged] = s.helpers[0];
  assert.deepEqual([pid, dest, textOf(staged), s.quits()], ['4242', s.app, 'new', 1]);
  assert.deepEqual(s.asked, []);
  // The quit that follows starts no second helper.
  assert.equal(s.instance.applyOnQuit(), false);
  // A page held the quit back and the helper gave up: the version still waits and goes in at a later quit.
  s.world.clock += 10 * 60 * 1000;
  assert.equal(s.instance.waiting(), '1.1.0');
  assert.equal(s.instance.applyOnQuit(), true);
});

test('quitting with a waiting version starts the helper that does not reopen', async t => {
  const s = setup(t);
  assert.equal(s.instance.applyOnQuit(), false);
  await s.instance.auto();
  assert.equal(s.instance.applyOnQuit(), true);
  const [pid, dest, ready, staged, old, , , identity] = s.quitHelpers[0];
  assert.deepEqual([pid, dest, ready, identity], ['4242', s.app, s.readyApp, updater.IDENTITY_NAME]);
  assert.equal(path.dirname(staged), path.dirname(s.app));
  assert.equal(path.dirname(old), path.dirname(s.app));
  assert.equal(s.helpers.length, 0);
});

test('a waiting version is found again after a start, and goes once the app has it', async t => {
  const s = setup(t);
  await s.instance.auto();
  assert.equal(s.make().waiting(), '1.1.0');
  const updated = s.make({ info: { version: '1.1.0', execPath: path.join(s.app, 'Contents', 'MacOS', 'T-Browser'), isPackaged: true, arch: 'arm64', pid: 1 } });
  assert.equal(updated.waiting(), '');
  assert.equal(fs.existsSync(s.readyApp), false);
});

test('automatic: a failing build is quiet, tried again after a day, and only so often', async t => {
  const s = setup(t, { buildFails: true });
  await s.instance.auto();
  await s.instance.auto();
  assert.equal(builds(s), 1);
  for (let round = 0; round < 5; round += 1) { s.world.clock += updater.RETRY_AFTER; await s.instance.auto(); }
  assert.equal(builds(s), updater.BUILD_LIMIT);
  assert.deepEqual(s.asked, []);
  assert.equal(s.instance.waiting(), '');
  assert.equal(textOf(s.app), 'old');
  assert.match(fs.readFileSync(path.join(s.dir, 'update.log'), 'utf8'), /Failed: /);
  // A newer version has its own count.
  s.world.remote = '1.2.0';
  s.world.buildFails = false;
  await s.instance.auto();
  assert.equal(s.instance.waiting(), '1.2.0');
});

test('automatic: a build that the quit ends is not counted as failed', async t => {
  let release;
  const s = setup(t, { gate: new Promise(resolve => { release = resolve; }), buildFails: true });
  const running = s.instance.auto();
  while (!s.ran('node').some(call => call.args.includes('--for-updater'))) await new Promise(setImmediate);
  s.instance.cancel();
  release();
  await running;
  assert.equal(fs.existsSync(path.join(s.dir, 'attempts.json')), false);
});

test('automatic: without Git or Node nothing happens, and macOS is not asked to install anything', async t => {
  const noTools = setup(t, { commandLineTools: false });
  // Only the Git of the system on the PATH, the one that would ask.
  const real = fs.existsSync;
  t.mock.method(fs, 'existsSync', file => (/\/git$/.test(file) && file !== '/usr/bin/git' ? false : real(file)));
  await noTools.instance.auto();
  assert.equal(noTools.ran('git').length, 0);
  assert.deepEqual(noTools.asked, []);
  t.mock.restoreAll();

  const noNode = setup(t, { node: false });
  t.mock.method(fs, 'existsSync', file => (/\/(node|npm)$/.test(file) && !file.startsWith(noNode.root) ? false : real(file)));
  await noNode.instance.auto();
  assert.equal(builds(noNode), 0);
  assert.deepEqual(noNode.asked, []);
});

test('automatic: a version that fails the signature check is never offered or applied', async t => {
  const s = setup(t, { installedSigned: true, builtSigned: false });
  await s.instance.auto();
  assert.equal(s.instance.waiting(), '');
  assert.equal(s.instance.applyOnQuit(), false);
  s.world.clock += updater.RETRY_AFTER;
  await s.instance.auto();
  assert.equal(builds(s), 1);
  assert.deepEqual(s.asked, []);

  const noIdentity = setup(t, { installedSigned: true, identity: false });
  await noIdentity.instance.auto();
  assert.equal(builds(noIdentity), 0);
});

test('Restart to Update checks the signature again', async t => {
  const s = setup(t, { installedSigned: false });
  await s.instance.auto();
  // The installed app is now signed with the certificate and the waiting one is not.
  const other = s.make({ run: async (file, args) => ({ error: null, stdout: '', stderr: args.at(-1) === s.app ? AUTHORITY : 'Signature=adhoc\n' }) });
  await other.restartNow();
  assert.equal(s.asked.at(-1).message, 'This update cannot be installed');
  assert.equal(s.helpers.length + s.quits(), 0);
  assert.equal(other.waiting(), '');
  assert.equal(fs.existsSync(s.readyApp), false);
});

test('Check for Updates while an automatic build runs or waits', async t => {
  let release;
  const s = setup(t, { gate: new Promise(resolve => { release = resolve; }) });
  const running = s.instance.auto();
  while (s.instance.state() !== 'updating') await new Promise(setImmediate);
  await s.instance.check();
  await s.instance.auto();
  assert.deepEqual(s.asked, []);
  release();
  await running;
  assert.equal(builds(s), 1);
  await s.instance.check();
  assert.equal(s.asked.at(-1).message, 'Version 1.1.0 is ready');
  assert.equal(builds(s), 1);
});

test('the menu offers Restart to Update only while a version waits', () => {
  const item = updateReady => flattenTemplate(buildTemplate({ updateReady })).find(entry => entry.id === 'restartToUpdate');
  assert.equal(item(false), undefined);
  assert.equal(item(true).label, 'Restart to Update');
});

test('the switch is on unless it was turned off', () => {
  const { normalizeSettings } = require('../main/browser-settings');
  assert.equal(normalizeSettings({}).updates.automatic, true);
  assert.equal(normalizeSettings({ updates: { automatic: false } }).updates.automatic, false);
});

test('the UI windows ask for the waiting version and are told of it', () => {
  const { installUpdateHost } = require('../main/update-host');
  const handlers = {};
  const sent = [];
  let restarts = 0;
  const shell = { win: { webContents: { isDestroyed: () => false, send: (channel, message) => sent.push([channel, message]) } } };
  const tell = installUpdateHost({
    ipcMain: { handle: (channel, run) => { handlers[channel] = run; } },
    browser: { everyShellOf: event => (event.ui ? shell : null), everyShell: () => [shell] },
    updater: { waiting: () => '1.1.0', restartNow: async () => { restarts += 1; } },
  });
  assert.deepEqual(handlers['chrome:update']({ ui: true }), { version: '1.1.0' });
  assert.throws(() => handlers['chrome:update-restart']({}), /Not allowed/);
  handlers['chrome:update-restart']({ ui: true });
  assert.equal(restarts, 1);
  tell();
  assert.deepEqual(sent, [['page:command', { name: 'update', payload: { version: '1.1.0' } }]]);
});

// ---- the helper of a plain quit, run for real on folders of the test, with stand-ins for ps and codesign ----

function quitSwap(t, { open = false, installed = AUTHORITY, built = AUTHORITY, brokenMove = false } = {}) {
  const root = temporary(t);
  const dest = path.join(root, 'T-Browser.app');
  const ready = path.join(root, 'ready', 'T-Browser.app');
  const staged = path.join(root, '.T-Browser.app.update-quit');
  const old = path.join(root, '.T-Browser.app.old-quit-1');
  bundle(dest, 'old');
  bundle(ready, 'new');
  const log = path.join(root, 'update.log');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  tool('ps', open ? `echo "${dest}/Contents/MacOS/T-Browser"` : 'echo /sbin/launchd');
  tool('codesign', `case "$2" in "${dest}") printf '%s' '${installed}' >&2;; *) printf '%s' '${built}' >&2;; esac`);
  if (brokenMove) tool('mv', 'case "$1" in *.update-quit) echo "mv: refused" >&2; exit 1;; esac\nexec /bin/mv "$@"');
  const gone = childProcess.spawnSync('/usr/bin/true').pid;
  const result = childProcess.spawnSync('/bin/sh', ['-c', updater.QUIT_SCRIPT, 'helper', String(gone), dest, ready, staged, old, log, '4', updater.IDENTITY_NAME],
    { env: { PATH: `${bin}:/usr/bin:/bin` }, timeout: 30000 });
  return { status: result.status, dest, ready, staged, old, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('the quit helper puts the new version in place', t => {
  const s = quitSwap(t);
  assert.equal(s.status, 0, s.log);
  assert.equal(textOf(s.dest), 'new');
  assert.equal(fs.existsSync(s.staged), false);
  assert.equal(fs.existsSync(s.old), false);
});

test('the quit helper leaves an app that is open again, and keeps the version', t => {
  const s = quitSwap(t, { open: true });
  assert.equal(s.status, 0);
  assert.equal(textOf(s.dest), 'old');
  assert.equal(textOf(s.ready), 'new');
  assert.equal(fs.existsSync(s.staged), false);
});

test('the quit helper refuses a version without the certificate of the installed app', t => {
  const s = quitSwap(t, { built: 'Signature=adhoc' });
  assert.equal(s.status, 1);
  assert.equal(textOf(s.dest), 'old');
  assert.equal(fs.existsSync(s.ready), false);
  assert.equal(quitSwap(t, { installed: 'Signature=adhoc', built: 'Signature=adhoc' }).status, 0);
});

test('a failure of the quit helper leaves the installed app as it was', t => {
  const s = quitSwap(t, { brokenMove: true });
  assert.equal(s.status, 1);
  assert.equal(textOf(s.dest), 'old');
  assert.equal(fs.existsSync(s.old), false);
  assert.match(s.log, /restoring the old one/);
});

// ---- the swap helper, run for real on folders of the test ----

function swap(t, { pid, brokenMove = false, tries = '4' } = {}) {
  const root = temporary(t);
  const dest = path.join(root, 'T-Browser.app');
  const staged = path.join(root, '.T-Browser.app.update');
  const old = path.join(root, '.T-Browser.app.old-1');
  bundle(dest, 'old');
  bundle(staged, 'new');
  const log = path.join(root, 'update.log');
  const opened = path.join(root, 'opened');
  const opener = path.join(root, 'open.sh');
  fs.writeFileSync(opener, `#!/bin/sh\necho "$1" >> "${opened}"\n`, { mode: 0o755 });
  let PATH = '/usr/bin:/bin';
  if (brokenMove) {
    // An "mv" that fails for the move of the new bundle only.
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'mv'), '#!/bin/sh\ncase "$1" in *.update) echo "mv: refused" >&2; exit 1;; esac\nexec /bin/mv "$@"\n', { mode: 0o755 });
    PATH = `${bin}:${PATH}`;
  }
  // A process that has ended stands for the app that quit.
  const gone = childProcess.spawnSync('/usr/bin/true').pid;
  const result = childProcess.spawnSync('/bin/sh', ['-c', updater.SWAP_SCRIPT, 'helper', String(pid || gone), dest, staged, old, log, opener, tries], { env: { PATH }, timeout: 30000 });
  const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  return { status: result.status, dest, staged, old, log: read(log), opened: read(opened) };
}

test('the helper replaces the bundle and opens it again', t => {
  const s = swap(t);
  assert.equal(s.status, 0);
  assert.equal(textOf(s.dest), 'new');
  assert.equal(fs.existsSync(s.staged), false);
  assert.equal(fs.existsSync(s.old), false);
  assert.equal(s.opened, `${s.dest}\n`);
});

test('a swap failure restores the old app and opens it', t => {
  const s = swap(t, { brokenMove: true });
  assert.equal(s.status, 1);
  assert.equal(textOf(s.dest), 'old');
  assert.equal(fs.existsSync(s.old), false);
  assert.equal(fs.existsSync(s.staged), false);
  assert.match(s.log, /restoring the old one/);
  assert.equal(s.opened, `${s.dest}\n`);
});

test('the helper changes nothing while the app does not quit', t => {
  const s = swap(t, { pid: process.pid, tries: '2' });
  assert.equal(s.status, 1);
  assert.equal(textOf(s.dest), 'old');
  assert.equal(fs.existsSync(s.staged), false);
  assert.equal(s.opened, '');
});
