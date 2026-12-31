'use strict';
// The one rename of the installed bundle ("The name" in docs/design/browser-app-updates.md). The updater of 3.9.5 and older puts the new version
// at the path of the running one, "T-Agent Browser.app". The new version, at its first start from there, hands a small detached shell helper the
// job of renaming it to "T-Browser.app" and quits; the helper waits for the app to end, renames the bundle and opens it. It is a rename, so the
// bundle that was built and checked is the one that stays, a Dock tile follows it, and nothing is deleted except an older copy of this app that
// already sits at the new name. Tried once for each version: when it cannot be done the app simply goes on under the old file name.
// No Electron import here (test/browser-app-rename.test.js).
const nodeFs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { APP_NAME, LEGACY_BUNDLE } = require('./app-name');

const BUNDLE_ID = 'local.t-agent.browser'; // scripts/build-browser-app.js, which is not in the package
const MARKER = 'bundle-rename.json';
const WAIT_TRIES = 120; // half seconds the helper waits for the app to quit
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

// $1 pid of the app, $2 the bundle under its old name, $3 the new name, $4 where a bundle already at the new name waits, $5 the command that
// opens a bundle, $6 lsregister, $7 how often to look for the app.
const RENAME_SCRIPT = `
pid=$1; from=$2; to=$3; aside=$4; opener=$5; lsregister=$6; tries=$7
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n+1))
  if [ "$n" -gt "$tries" ]; then exit 1; fi
  sleep 0.5
done
if [ -e "$to" ]; then mv "$to" "$aside" || { "$opener" "$from"; exit 1; }; fi
if ! mv "$from" "$to"; then
  if [ -e "$aside" ]; then mv "$aside" "$to"; fi
  "$opener" "$from"
  exit 1
fi
rm -rf "$aside"
"$lsregister" -u "$from" >/dev/null 2>&1
"$lsregister" -f "$to" >/dev/null 2>&1
"$opener" "$to" || { sleep 2; "$opener" "$to"; }
`;

function bundleIdOf(bundle) {
  try {
    return childProcess.execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

function spawnHelper(args) {
  const child = childProcess.spawn('/bin/sh', ['-c', RENAME_SCRIPT, 'tagent-browser-rename', ...args], { detached: true, stdio: 'ignore', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME || '' } });
  child.on('error', () => {});
  child.unref();
}

// Starts the rename when this start needs it; true means the caller must quit now.
function renameLegacyBundle({
  execPath, isPackaged, version, userData, pid, fs = nodeFs, bundleId = bundleIdOf, startHelper = spawnHelper,
  opener = '/usr/bin/open', lsregister = LSREGISTER, waitTries = WAIT_TRIES,
}) {
  if (!isPackaged) return false;
  const bundle = path.resolve(execPath, '..', '..', '..');
  if (path.basename(bundle) !== LEGACY_BUNDLE) return false;
  const folder = path.dirname(bundle);
  // A build output in a checkout, and a copy macOS runs from a read-only place of its own, stay as they are.
  if (path.basename(folder) === 'dist' || bundle.includes('/AppTranslocation/')) return false;
  const target = path.join(folder, `${APP_NAME}.app`);
  const marker = path.join(userData, MARKER);
  try {
    fs.accessSync(folder, fs.constants.W_OK);
    // Something else under the new name is not ours to replace.
    if (fs.existsSync(target) && bundleId(target) !== BUNDLE_ID) return false;
    let tried = null;
    try { tried = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch { /* never tried */ }
    if (tried && tried.version === version && tried.bundle === bundle) return false;
    // Written before the helper starts: without it a rename that fails would be tried at every start, each one a restart.
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ version, bundle }));
    startHelper([String(pid), bundle, target, path.join(folder, `.${APP_NAME}.app.old-${pid}`), opener, lsregister, String(waitTries)]);
    return true;
  } catch { return false; }
}

module.exports = { renameLegacyBundle, spawnHelper, RENAME_SCRIPT, BUNDLE_ID, MARKER };
