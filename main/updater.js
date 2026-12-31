'use strict';
// The installed app updates itself from origin/main of its public repository ("Updating from the app" in docs/design/browser-app-updates.md): by
// itself while "Update automatically" is on, and with "Check for Updates…". It keeps a checkout of its own in <updater folder>/source, builds there
// with scripts/build-browser-app.js while the browser stays usable, and keeps the built bundle in <updater folder>/ready. A small detached shell
// helper puts it in the place of the installed app after the app has quit: on "Restart to Update" / "Restart and Update" it also opens it again, on
// a plain quit it does not. No Electron import here: the file system, the process runner, the dialogs, the timers and what is known about the
// running app are passed in (test/browser-app-updater.test.js).
const nodeFs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const REPOSITORY = 'https://github.com/TorinMars/t-browser.git';
const { APP_NAME } = require('./app-name');
const IDENTITY_NAME = 'T-Agent Browser Local Signing'; // scripts/browser-app-cert.js, which is not in the package
const NODE_MAJOR = 24;
const ENV_MARKER = '__TAGENT_ENV__';
const MINUTE = 60 * 1000;
const WAIT_TRIES = 240; // half seconds the helper waits for the app to quit
const START_DELAY = 3 * MINUTE; // the first automatic check after the start
const INTERVAL = 4 * 60 * MINUTE; // and the next ones
const BUILD_LIMIT = 3; // automatic builds of one version, ever
const RETRY_AFTER = 24 * 60 * MINUTE; // and at least this far apart
const LOG_LIMIT = 512 * 1024;
const NICENESS = '15';

// What is taken from the person's login shell, next to its PATH.
const SHELL_VARIABLES = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'ELECTRON_GET_USE_PROXY', 'GLOBAL_AGENT_HTTP_PROXY', 'GLOBAL_AGENT_HTTPS_PROXY', 'GLOBAL_AGENT_NO_PROXY', 'ELECTRON_MIRROR', 'NODE_EXTRA_CA_CERTS'];

// The helper: $1 pid of the app, $2 installed bundle, $3 new bundle (next to it), $4 where the old one is kept until the new one is in place,
// $5 log, $6 the command that opens a bundle, $7 how often to look for the app.
const SWAP_SCRIPT = `
pid=$1; dest=$2; staged=$3; old=$4; log=$5; opener=$6; tries=$7
say() { echo "helper: $1" >>"$log"; }
reopen() { "$opener" "$dest" >>"$log" 2>&1 || { sleep 2; "$opener" "$dest" >>"$log" 2>&1; }; }
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n+1))
  if [ "$n" -gt "$tries" ]; then say "the app did not quit; nothing was replaced"; rm -rf "$staged"; exit 1; fi
  sleep 0.5
done
if [ ! -d "$staged" ] || [ -e "$old" ]; then say "the new version is not ready; nothing was replaced"; reopen; exit 1; fi
if ! mv "$dest" "$old" 2>>"$log"; then say "the installed app could not be moved; nothing was replaced"; rm -rf "$staged"; reopen; exit 1; fi
if ! mv "$staged" "$dest" 2>>"$log"; then
  say "the new version could not be put in place; restoring the old one"
  if mv "$old" "$dest" 2>>"$log"; then rm -rf "$staged"; reopen; else say "the old version is at $old"; fi
  exit 1
fi
rm -rf "$old"
say "updated $dest"
reopen
`;

// The helper of a plain quit: $1 pid of the app, $2 installed bundle, $3 the built bundle, $4 where it is copied to (next to the installed
// one), $5 where the old one is kept until the new one is in place, $6 log, $7 how often to look for the app, $8 the certificate's name. It
// opens nothing, and changes nothing when the app is open again. It checks the signature as the updater does.
const QUIT_SCRIPT = `
pid=$1; dest=$2; ready=$3; staged=$4; old=$5; log=$6; tries=$7; identity=$8
say() { echo "helper: $1" >>"$log"; }
open_again() { ps -axww -o comm= | grep -qF "$dest/Contents/MacOS/"; }
later() { say "the app is open again; the update waits for the next quit"; rm -rf "$staged"; exit 0; }
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n+1))
  if [ "$n" -gt "$tries" ]; then say "the app did not quit; nothing was replaced"; exit 1; fi
  sleep 0.5
done
if [ ! -d "$ready" ] || [ ! -d "$dest" ] || [ -e "$old" ]; then say "the new version is not ready; nothing was replaced"; exit 1; fi
if open_again; then later; fi
rm -rf "$staged"
if ! ditto --clone "$ready" "$staged" 2>>"$log"; then say "the new version could not be copied; nothing was replaced"; rm -rf "$staged"; exit 1; fi
xattr -dr com.apple.quarantine "$staged" 2>/dev/null
if ! installed=$(codesign -dvv "$dest" 2>&1) || ! built=$(codesign -dvv "$staged" 2>&1); then say "the signature could not be read; nothing was replaced"; rm -rf "$staged"; exit 1; fi
if printf '%s\\n' "$installed" | grep -qxF "Authority=$identity" && ! printf '%s\\n' "$built" | grep -qxF "Authority=$identity"; then
  say "the new version is not signed with the certificate of the installed app; nothing was replaced"; rm -rf "$staged" "$ready"; exit 1
fi
if open_again; then later; fi
if ! mv "$dest" "$old" 2>>"$log"; then say "the installed app could not be moved; nothing was replaced"; rm -rf "$staged"; exit 1; fi
if ! mv "$staged" "$dest" 2>>"$log"; then
  say "the new version could not be put in place; restoring the old one"
  if mv "$old" "$dest" 2>>"$log"; then rm -rf "$staged"; else say "the old version is at $old"; fi
  exit 1
fi
rm -rf "$old"
say "updated $dest"
`;

class UpdateError extends Error {
  constructor(step, detail) { super(detail ? `${step}: ${detail}` : step); this.step = step; this.detail = detail || ''; }
}

const versionParts = text => (/^(\d+)\.(\d+)\.(\d+)$/.exec(String(text)) || []).slice(1).map(Number);

function isNewer(candidate, current) {
  const a = versionParts(candidate);
  const b = versionParts(current);
  if (a.length !== 3 || b.length !== 3) return false;
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}

// The variables of `env -0` output after the marker.
function parseShellEnvironment(text) {
  const parts = String(text).split('\0');
  const at = parts.indexOf(ENV_MARKER);
  const found = {};
  if (at < 0) return found;
  for (const entry of parts.slice(at + 1)) {
    const equals = entry.indexOf('=');
    if (equals > 0) found[entry.slice(0, equals)] = entry.slice(equals + 1);
  }
  return found;
}

// The environment of the tools: the app's own (minimal when started from the Finder) with the login shell's PATH and proxy variables, and the
// variables the Electron download reads behind a proxy.
function toolEnvironment(appEnv, shellEnv) {
  const env = { ...appEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  for (const name of SHELL_VARIABLES) if (shellEnv[name]) env[name] = shellEnv[name];
  const dirs = [...String(shellEnv.PATH || '').split(':'), ...String(appEnv.PATH || '').split(':'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  env.PATH = [...new Set(dirs.filter(Boolean))].join(':');
  env.GIT_TERMINAL_PROMPT = '0';
  const https = env.https_proxy || env.HTTPS_PROXY;
  const http = env.http_proxy || env.HTTP_PROXY || https;
  if (https || http) {
    env.ELECTRON_GET_USE_PROXY ||= '1';
    env.HTTPS_PROXY ||= https || http;
    env.HTTP_PROXY ||= http;
    env.GLOBAL_AGENT_HTTPS_PROXY ||= env.HTTPS_PROXY;
    env.GLOBAL_AGENT_HTTP_PROXY ||= env.HTTP_PROXY;
  }
  return env;
}

// Where Node.js can be, in the order tried: PATH, nvm (newest first), Homebrew, /usr/local.
function nodeFolders({ fs, env, home }) {
  const nvm = path.join(home, '.nvm', 'versions', 'node');
  let versions = [];
  try { versions = fs.readdirSync(nvm); } catch { /* no nvm */ }
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  return [...new Set([
    ...String(env.PATH || '').split(':').filter(Boolean),
    ...versions.map(name => path.join(nvm, name, 'bin')),
    '/opt/homebrew/bin', '/opt/homebrew/opt/node@24/bin', '/usr/local/bin', '/usr/local/opt/node@24/bin',
  ])];
}

async function findNode({ fs, run, env, home }) {
  for (const folder of nodeFolders({ fs, env, home })) {
    const node = path.join(folder, 'node');
    const npm = path.join(folder, 'npm');
    if (!fs.existsSync(node) || !fs.existsSync(npm)) continue;
    const result = await run(node, ['--version'], { env, timeout: MINUTE });
    if (!result.error && Number((/^v(\d+)\./.exec(result.stdout.trim()) || [])[1]) >= NODE_MAJOR) return { node, npm, folder };
  }
  return null;
}

// The real process runner: each command in a process group of its own, so cancel() (the app quits) ends it with everything it started. Its
// output goes to the log unless `quiet`. Resolves { error, stdout, stderr } and never rejects.
function createRunner({ log }) {
  const running = new Set();
  const stop = child => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  // `low`: the command and what it starts run at a lower priority (the automatic build).
  const run = (command, commandArgs, { cwd, env, timeout, quiet = false, low = false } = {}) => new Promise(resolve => {
    const file = low ? '/usr/bin/nice' : command;
    const args = low ? ['-n', NICENESS, command, ...commandArgs] : commandArgs;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    const keep = (text, chunk) => (text + chunk).slice(-1024 * 1024);
    try { child = childProcess.spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { resolve({ error, stdout, stderr }); return; }
    running.add(child);
    const timer = timeout ? setTimeout(() => { timedOut = true; stop(child); }, timeout) : null;
    child.stdout.on('data', chunk => { stdout = keep(stdout, chunk); if (!quiet) log(String(chunk)); });
    child.stderr.on('data', chunk => { stderr = keep(stderr, chunk); if (!quiet) log(String(chunk)); });
    let settled = false;
    const done = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(child);
      resolve({ error, stdout, stderr });
    };
    child.on('error', done);
    child.on('close', code => done(code === 0 ? null : new Error(timedOut ? 'timed out' : `ended with code ${code}`)));
  });
  run.cancel = () => { for (const child of running) stop(child); };
  return run;
}

// The helper runs on after the app has quit, in a session of its own.
function spawnHelper(args, { env }) {
  const child = childProcess.spawn('/bin/sh', ['-c', SWAP_SCRIPT, 'tagent-browser-update', ...args], { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
}

function spawnQuitHelper(args, { env }) {
  const child = childProcess.spawn('/bin/sh', ['-c', QUIT_SCRIPT, 'tagent-browser-update-quit', ...args], { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
}

// dialogs: ask({ message, detail, buttons }) resolves the index of the button chosen (buttons[0] is also Escape when it is "Cancel" or "Later");
// showLog(file). info: { version, execPath, isPackaged, arch, pid }. `automatic` reads the "Update automatically" setting; `background` is false
// in a test run or a self-test: then nothing is checked, restored or applied without the person.
function createUpdater({
  dir, info, dialogs, quit, run, log, fs = nodeFs, env = process.env, home = require('node:os').homedir(), t = text => text,
  progress = () => {}, changed = () => {}, startHelper = spawnHelper, repository = REPOSITORY, opener = '/usr/bin/open', waitTries = WAIT_TRIES,
  automatic = () => false, background = false, startQuitHelper = spawnQuitHelper, now = Date.now, timers = { set: setTimeout, clear: clearTimeout },
}) {
  const source = path.join(dir, 'source');
  const logFile = path.join(dir, 'update.log');
  const write = text => { try { fs.appendFileSync(logFile, text); } catch { /* the log never stops an update */ } };
  const runner = run || createRunner({ log: log || write });
  let state = 'idle'; // 'idle' | 'checking' | 'updating' | 'asking'
  let ready = null; // a built version that waits: { version, app }
  const readyDir = path.join(dir, 'ready');
  const readyInfo = path.join(readyDir, 'ready.json');
  const attemptsFile = path.join(dir, 'attempts.json');
  const live = () => background && info.isPackaged;
  let cancelled = false; // the app quits: a build that ends now has not failed
  let applying = false;
  let handedAt = null; // when a helper that reopens the app was started
  let timer = null;
  let stopped = false;

  const setState = next => { if (next !== state) { state = next; changed(); } };
  const tell = (message, ...details) => dialogs.ask({ message: t(message), detail: details.filter(Boolean).map(t).join('\n\n'), buttons: [t('OK')] });

  async function must(step, file, args, options) {
    write(`\n== ${step}: ${[path.basename(file), ...args].join(' ')}\n`);
    const result = await runner(file, args, options);
    if (result.error) {
      const lines = String(result.stderr || result.stdout || '').split('\n').map(line => line.trim()).filter(Boolean);
      write(`${result.error.message}\n`);
      throw new UpdateError(step, lines.slice(-3).join('\n') || result.error.message);
    }
    return result;
  }

  const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const complete = app => fs.existsSync(path.join(app, 'Contents', 'Info.plist'));
  const discard = () => { ready = null; fs.rmSync(readyDir, { recursive: true, force: true }); };
  const rotateLog = () => { try { fs.renameSync(logFile, `${logFile}.previous`); } catch { /* no earlier log */ } };
  const handedOver = () => handedAt !== null && now() - handedAt < waitTries * 500;

  // A built version stays in a folder of its own, so a later build in the checkout does not touch it.
  function keep(app, version) {
    const kept = path.join(readyDir, `${APP_NAME}.app`);
    discard();
    fs.mkdirSync(readyDir, { recursive: true });
    fs.renameSync(app, kept);
    fs.writeFileSync(readyInfo, `${JSON.stringify({ version })}\n`);
    ready = { version, app: kept };
    return kept;
  }

  // At the start: a version that was built before and still waits; anything older or incomplete goes.
  function restore() {
    const saved = readJson(readyInfo);
    const app = path.join(readyDir, `${APP_NAME}.app`);
    if (saved && isNewer(saved.version, info.version) && complete(app)) ready = { version: saved.version, app };
    else discard();
  }

  // How often an automatic build of a version may run.
  const mayBuild = version => {
    const entry = (readJson(attemptsFile) || {})[version];
    return !entry || (entry.count < BUILD_LIMIT && now() - entry.at >= RETRY_AFTER);
  };
  function countBuild(version, count) {
    const all = readJson(attemptsFile) || {};
    all[version] = { count: count || ((all[version] && all[version].count) || 0) + 1, at: now() };
    try { fs.writeFileSync(attemptsFile, `${JSON.stringify(all)}\n`); } catch { /* the log says what happened */ }
  }

  async function environment() {
    const shell = env.SHELL || '/bin/zsh';
    // Quiet: the variables of the person's shell never go to the log.
    const result = await runner(shell, ['-ilc', `printf '\\0${ENV_MARKER}\\0'; /usr/bin/env -0`], { env, timeout: 20 * 1000, quiet: true });
    return toolEnvironment(env, parseShellEnvironment(result.stdout));
  }

  // The newest commit of origin/main in the app's own checkout: { commit, version }.
  async function latest(tools) {
    const step = 'Looking for a new version';
    if (!fs.existsSync(path.join(source, '.git'))) {
      // Cloned next to its place and renamed, so a folder called "source" is always complete. Both folders are the updater's own.
      const fresh = `${source}.new`;
      fs.rmSync(fresh, { recursive: true, force: true });
      fs.rmSync(source, { recursive: true, force: true });
      await must(step, 'git', ['clone', '--depth', '1', '--branch', 'main', repository, fresh], { env: tools, timeout: 10 * MINUTE });
      fs.renameSync(fresh, source);
    }
    const git = (args, timeout = MINUTE) => must(step, 'git', args, { cwd: source, env: tools, timeout });
    await git(['fetch', '--depth', '1', repository, 'main'], 10 * MINUTE);
    const commit = (await git(['rev-parse', 'FETCH_HEAD'])).stdout.trim();
    const text = (await git(['show', `${commit}:package.json`])).stdout;
    let version = '';
    try { ({ version } = JSON.parse(text)); } catch { /* below */ }
    if (versionParts(version).length !== 3) throw new UpdateError(step, 'package.json of main has no valid version');
    return { commit, version };
  }

  // Whether a bundle is signed with the local certificate (else ad hoc).
  async function signedWithCertificate(step, bundle, tools) {
    const result = await must(step, 'codesign', ['-dvv', bundle], { env: tools, timeout: MINUTE });
    return `${result.stdout}\n${result.stderr}`.split('\n').includes(`Authority=${IDENTITY_NAME}`);
  }

  const refuseSigning = () => tell('This update cannot be installed',
    'The installed app is signed with the certificate "T-Agent Browser Local Signing", and the new version would be signed ad hoc. Saved passwords and cookies depend on the signature.',
    'Check the certificate in Keychain Access, then try again.');

  const runningBundle = () => {
    const bundle = path.resolve(info.execPath, '..', '..', '..');
    if (!bundle.endsWith('.app')) throw new UpdateError('Looking for a new version', `the running app is not a bundle: ${info.execPath}`);
    return bundle;
  };

  // What a build needs: { node, certificate }, or { missing: 'node' | 'certificate' }.
  async function requirements(bundle, tools) {
    const node = await findNode({ fs, run: runner, env: tools, home });
    if (!node) return { missing: 'node' };
    const certificate = await signedWithCertificate('Checking the signature', bundle, tools);
    if (certificate) {
      const identities = await runner('security', ['find-identity', '-v', '-p', 'codesigning'], { env: tools, timeout: MINUTE });
      if (identities.error || !identities.stdout.includes(`"${IDENTITY_NAME}"`)) return { missing: 'certificate' };
    }
    return { node, certificate };
  }

  // Builds `commit`; resolves the built bundle, or null when its signature does not allow it to be installed.
  async function build({ commit, tools, node, certificate, low = false, report = progress }) {
    const nodeEnv = { ...tools, PATH: `${node.folder}:${tools.PATH}` };
    report(0.1);
    await must('Downloading the source', 'git', ['reset', '--hard', commit], { cwd: source, env: tools, timeout: 5 * MINUTE, low });
    report(0.2);
    await must('Installing the packages', node.npm, ['ci', '--include=dev'], { cwd: source, env: nodeEnv, timeout: 20 * MINUTE, low });
    report(0.5);
    await must('Building the app', node.node, [path.join(source, 'scripts', 'build-browser-app.js'), '--arch', info.arch, '--for-updater'], { cwd: source, env: nodeEnv, timeout: 40 * MINUTE, low });
    report(0.9);
    const app = path.join(source, 'dist', `${APP_NAME}.app`);
    if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) throw new UpdateError('Building the app', 'no app was written');
    if (certificate && !await signedWithCertificate('Checking the signature', app, tools)) return null;
    return app;
  }

  // Copies the new bundle next to the running one (so that a folder that cannot be written is told while the app still runs), starts the helper
  // and quits.
  async function restart({ app, bundle, tools }) {
    const step = 'Preparing the new version';
    const folder = path.dirname(bundle);
    const staged = path.join(folder, `.${path.basename(bundle)}.update`);
    const old = path.join(folder, `.${path.basename(bundle)}.old-${info.pid}`);
    try {
      fs.rmSync(staged, { recursive: true, force: true });
      await must(step, 'ditto', [app, staged], { env: tools, timeout: 10 * MINUTE });
      await runner('xattr', ['-dr', 'com.apple.quarantine', staged], { env: tools, timeout: MINUTE }); // "no such xattr" is not an error
      startHelper([String(info.pid), bundle, staged, old, logFile, opener, String(waitTries)], { env: { ...tools, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
    } catch (error) {
      fs.rmSync(staged, { recursive: true, force: true });
      throw error instanceof UpdateError ? error : new UpdateError(step, error.message);
    }
    // The built bundle stays until the next start removes it: a quit that a page holds back must not lose it.
    handedAt = now();
    quit();
  }

  async function update() {
    const bundle = runningBundle();
    const tools = await environment();
    if ((await runner('git', ['--version'], { env: tools, timeout: MINUTE })).error) {
      await tell('Git is needed to update', 'Install the Xcode command line tools: open Terminal and run xcode-select --install. Then try again.');
      return;
    }
    const found = await latest(tools);
    if (!isNewer(found.version, info.version)) {
      await tell(`You are up to date (${info.version})`);
      return;
    }
    let app = ready && ready.version === found.version && fs.existsSync(ready.app) ? ready.app : null;
    if (!app) {
      setState('asking');
      const answer = await dialogs.ask({
        message: t(`Version ${found.version} is available`),
        detail: [t(`You have version ${info.version}.`), t('The new version is built on this computer. You can go on browsing while it is built.')].join('\n\n'),
        buttons: [t('Cancel'), t('Update')],
      });
      if (answer !== 1) return;
      const need = await requirements(bundle, tools);
      if (need.missing === 'node') {
        await tell('Node.js 24 or newer is needed to update', 'Install it from nodejs.org, with nvm or with Homebrew (brew install node), then try again.');
        return;
      }
      if (need.missing) { await refuseSigning(); return; }
      setState('updating');
      app = await build({ commit: found.commit, tools, node: need.node, certificate: need.certificate });
      if (!app) { await refuseSigning(); return; }
      app = keep(app, found.version);
    }
    progress(-1);
    setState('asking');
    const answer = await dialogs.ask({
      message: t(`Version ${found.version} is ready`),
      detail: t('The app restarts to finish the update.'),
      buttons: [t('Later'), t('Restart and Update')],
    });
    if (answer === 1) await restart({ app, bundle, tools });
  }

  async function failed(error) {
    const step = error instanceof UpdateError ? error.step : 'Updating';
    write(`\nFailed: ${error && error.stack || error}\n`);
    progress(-1);
    const answer = await dialogs.ask({
      message: t('The update failed'),
      detail: [t(step), error instanceof UpdateError ? error.detail : String(error && error.message || error), t('The installed app was not changed.'), logFile].filter(Boolean).join('\n\n'),
      buttons: [t('OK'), t('Show Log')],
    });
    if (answer === 1) dialogs.showLog(logFile);
  }

  // The menu item. Only one at a time.
  async function check() {
    if (state !== 'idle') return;
    if (!info.isPackaged) {
      await tell('Updating works only in the installed app', 'This copy runs from a checkout of the repository. Update the checkout with git pull.');
      return;
    }
    setState('checking');
    try {
      fs.mkdirSync(dir, { recursive: true });
      rotateLog();
      write(`Update check, version ${info.version}\n`);
      await update();
    } catch (error) {
      await failed(error);
    } finally {
      progress(-1);
      setState('idle');
    }
  }

  // Whether git can be run without macOS asking to install the command line tools.
  async function gitUsable(tools) {
    const found = String(tools.PATH).split(':').map(folder => path.join(folder, 'git')).find(file => fs.existsSync(file));
    if ((!found || found === '/usr/bin/git') && (await runner('/usr/bin/xcode-select', ['-p'], { env: tools, timeout: MINUTE, quiet: true })).error) return false;
    return !(await runner('git', ['--version'], { env: tools, timeout: MINUTE })).error;
  }

  // The automatic check: builds a newer version without a word. What goes wrong is in the log only.
  async function auto() {
    if (!live() || !automatic() || state !== 'idle' || applying || handedOver()) return;
    setState('checking');
    try {
      fs.mkdirSync(dir, { recursive: true });
      try { if (fs.statSync(logFile).size > LOG_LIMIT) rotateLog(); } catch { /* no log yet */ }
      const tools = await environment();
      if (!await gitUsable(tools)) return;
      const found = await latest(tools);
      if (!isNewer(found.version, info.version) || (ready && ready.version === found.version && complete(ready.app))) return;
      if (!mayBuild(found.version)) return;
      const need = await requirements(runningBundle(), tools);
      if (need.missing) { write(`Not built by itself: no ${need.missing}\n`); return; }
      if (!automatic()) return;
      rotateLog();
      write(`Automatic update to ${found.version}, version ${info.version}\n`);
      setState('updating');
      try {
        const app = await build({ commit: found.commit, tools, node: need.node, certificate: need.certificate, low: true, report: () => {} });
        if (cancelled) return;
        if (!app) { write('The signature does not allow this version to be installed\n'); countBuild(found.version, BUILD_LIMIT); return; }
        // While "Restart to Update" copies the waiting version, it is not replaced.
        if (!applying) keep(app, found.version);
        countBuild(found.version);
      } catch (error) {
        if (!cancelled) countBuild(found.version);
        throw error;
      }
    } catch (error) {
      write(`\nFailed: ${error && error.stack || error}\n`);
    } finally {
      setState('idle');
    }
  }

  // "Restart to Update": the waiting version goes into place and the app opens again.
  async function restartNow() {
    if (!ready || applying || !info.isPackaged) return;
    applying = true;
    try {
      const bundle = runningBundle();
      const tools = toolEnvironment(env, {});
      if (!complete(ready.app)) { discard(); changed(); return; }
      if (await signedWithCertificate('Checking the signature', bundle, tools) && !await signedWithCertificate('Checking the signature', ready.app, tools)) {
        discard();
        changed();
        await refuseSigning();
        return;
      }
      await restart({ app: ready.app, bundle, tools });
    } catch (error) {
      await failed(error);
    } finally {
      applying = false;
    }
  }

  // The app quits while a version waits: the helper puts it in place after the process has ended. Quick: it only starts the helper.
  function applyOnQuit() {
    if (!live() || !automatic() || !ready || handedOver() || !complete(ready.app)) return false;
    try {
      const bundle = runningBundle();
      const folder = path.dirname(bundle);
      const staged = path.join(folder, `.${path.basename(bundle)}.update-quit`);
      const old = path.join(folder, `.${path.basename(bundle)}.old-quit-${info.pid}`);
      write(`Quit: version ${ready.version} goes into place\n`);
      startQuitHelper([String(info.pid), bundle, ready.app, staged, old, logFile, String(waitTries), IDENTITY_NAME], { env: { ...env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
      return true;
    } catch (error) {
      write(`\nFailed: ${error && error.stack || error}\n`);
      return false;
    }
  }

  // The schedule of the automatic check.
  function start() {
    if (!live() || timer) return;
    const tick = async () => {
      await auto();
      if (!stopped) timer = timers.set(tick, INTERVAL);
    };
    timer = timers.set(tick, START_DELAY);
  }
  function stop() { stopped = true; if (timer) timers.clear(timer); }

  if (live()) restore();

  return {
    check, auto, restartNow, applyOnQuit, start, stop,
    state: () => state,
    // The version "Restart to Update" offers, or ''. With the switch off nothing is offered outside "Check for Updates…".
    waiting: () => (automatic() && ready ? ready.version : ''),
    settingChanged: () => changed(),
    cancel: () => { cancelled = true; runner.cancel?.(); },
  };
}

module.exports = {
  createUpdater, createRunner, spawnHelper, findNode, toolEnvironment, parseShellEnvironment, isNewer, UpdateError,
  SWAP_SCRIPT, QUIT_SCRIPT, REPOSITORY, IDENTITY_NAME, ENV_MARKER, START_DELAY, INTERVAL, BUILD_LIMIT, RETRY_AFTER,
};
