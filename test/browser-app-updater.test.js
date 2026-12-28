// T-Agent Browser, "Check for Updates…" (main/updater.js): the flow with a faked process runner and dialogs in temporary folders, and the swap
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
function setup(t, { remote = '1.1.0', answers = [], node = true, git = true, buildFails = false, installedSigned = false, identity = true, builtSigned = installedSigned, packaged = true } = {}) {
  const root = temporary(t);
  const app = path.join(root, 'Applications', 'T-Agent Browser.app');
  bundle(app, 'old');
  const home = path.join(root, 'home');
  const bin = path.join(home, '.nvm', 'versions', 'node', 'v24.1.0', 'bin');
  if (node) { fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, 'node'), ''); fs.writeFileSync(path.join(bin, 'npm'), ''); }
  const dir = path.join(root, 'updater');
  const source = path.join(dir, 'source');
  const built = path.join(source, 'dist', 'T-Agent Browser.app');
  const calls = [];
  const asked = [];
  const helpers = [];
  const states = [];
  const shown = [];
  let quits = 0;
  const ok = (stdout = '', stderr = '') => ({ error: null, stdout, stderr });
  const fail = stderr => ({ error: new Error('ended with code 1'), stdout: '', stderr });
  const run = async (file, args, options = {}) => {
    const name = path.basename(file);
    calls.push({ name, args, env: options.env, cwd: options.cwd });
    if (args[0] === '-ilc') return ok(`noise\0${updater.ENV_MARKER}\0PATH=/nowhere\0https_proxy=http://proxy.test:1\0SECRET=no\0`);
    if (name === 'git') {
      if (args[0] === '--version') return git ? ok('git version 2') : fail('no git');
      if (args[0] === 'clone') { fs.mkdirSync(path.join(args.at(-1), '.git'), { recursive: true }); return ok(); }
      if (args[0] === 'rev-parse') return ok('abc123\n');
      if (args[0] === 'show') return ok(JSON.stringify({ version: remote }));
      return ok();
    }
    if (name === 'node' && args[0] === '--version') return ok('v24.1.0\n');
    if (name === 'node') { if (buildFails) return fail('codesign failed: no space left'); bundle(built, 'new'); return ok('Built'); }
    if (name === 'codesign') return ok('', (args.at(-1) === app ? installedSigned : builtSigned) ? AUTHORITY : 'Signature=adhoc\n');
    if (name === 'security') return ok(identity ? `  1) ${'A'.repeat(40)} "${updater.IDENTITY_NAME}"\n` : '     0 valid identities found\n');
    if (name === 'ditto') { fs.cpSync(args[0], args[1], { recursive: true }); return ok(); }
    return ok();
  };
  const instance = updater.createUpdater({
    dir, home, run, env: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' },
    info: { version: '1.0.0', execPath: path.join(app, 'Contents', 'MacOS', 'T-Agent Browser'), isPackaged: packaged, arch: 'arm64', pid: 4242 },
    dialogs: { ask: async question => { asked.push(question); return answers.shift() ?? 0; }, showLog: file => shown.push(file) },
    quit: () => { quits += 1; },
    changed: () => states.push(instance.state()),
    startHelper: args => helpers.push(args),
  });
  const ran = name => calls.filter(call => call.name === name);
  return { instance, root, app, dir, built, calls, ran, asked, helpers, states, shown, quits: () => quits };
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
  assert.deepEqual(build.args, [path.join(s.dir, 'source', 'scripts', 'build-browser-app.js'), '--arch', 'arm64']);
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

// ---- the swap helper, run for real on folders of the test ----

function swap(t, { pid, brokenMove = false, tries = '4' } = {}) {
  const root = temporary(t);
  const dest = path.join(root, 'T-Agent Browser.app');
  const staged = path.join(root, '.T-Agent Browser.app.update');
  const old = path.join(root, '.T-Agent Browser.app.old-1');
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
