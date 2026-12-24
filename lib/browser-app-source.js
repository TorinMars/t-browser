// The build inputs of T-Agent Browser.app and their hash. scripts/build-browser-app.js takes from here what it leaves out of the package and what
// it adds to it, and writes the hash into the bundle's Info.plist (TAgentBrowserSourceHash); services/browser-app-autobuild.js (in t-agent) compares the
// installed app's value with the current source after an update. See "Automatic rebuild after an update" in docs/design/browser-app-updates.md.
//
// Inputs: every file of the repository that goes into the package (all but PACKAGE_IGNORE and node_modules; package-lock.json stands for the
// packaged and the building dependencies), the helper's source in mac/ (compiled into the package), scripts/build-browser-app.js, scripts/browser-app/**,
// scripts/browser-app-cert.js (the build script loads it to choose the signing identity), lib/swift-toolchain.js (it finds the compiler during a
// build) and this file: a file of this repository that runs during a build is an input. Not the app version by itself (but package.json, which holds it, is a packaged file).
// The hash is SHA-256 (hex) over, for each input sorted by label (the path inside the source folder), the label, the length in bytes and the
// bytes. A changed, added, removed or renamed file changes it; time stamps and the source folder do not.
const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const INFO_KEY = 'TAgentBrowserSourceHash';
const APP_NAME = 'T-Agent Browser';

// What is left out of the packaged app: paths relative to the repository root (the regular expressions packager's `ignore` takes). The app is the
// root, so everything that is only for development is named here: the tests, documents, build and test code, vendor copies (their built form is in
// ui/dist/), build output, dot files and folders, and the Markdown files of the root.
const PACKAGE_IGNORE = Object.freeze([
  /^\/(spikes|mac|test|docs|scripts|lib|vendor|dist|coverage)($|\/)/, /^\/\.[^/]*($|\/)/, /^\/[^/]*\.md$/, /^\/node_modules\/\.cache($|\/)/, /(^|\/)\.DS_Store$/,
]);
// The folder that is not packaged as it is but compiled into the package.
const COMPILED_DIR = 'mac';

// Every regular file below `file` (or `file` itself), as absolute paths. `skip` gets the path relative to `base`, with a leading "/".
function filesBelow(fs, file, { base = file, skip = () => false } = {}) {
  let stat;
  try { stat = fs.statSync(file); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (!stat.isDirectory()) return [file];
  return fs.readdirSync(file).flatMap(name => {
    const child = path.join(file, name);
    return skip(`/${path.relative(base, child).split(path.sep).join('/')}`) ? [] : filesBelow(fs, child, { base, skip });
  });
}

// The inputs as [{ label, file }], sorted by label.
function sourceInputs({ root = ROOT, fs = nodeFs } = {}) {
  const ignored = relative => relative === '/node_modules' || PACKAGE_IGNORE.some(pattern => pattern.test(relative));
  const files = [
    ...filesBelow(fs, root, { skip: ignored }),
    ...filesBelow(fs, path.join(root, COMPILED_DIR), { skip: relative => relative.endsWith('/.DS_Store') }),
    ...['scripts/build-browser-app.js', 'scripts/browser-app', 'scripts/browser-app-cert.js', 'lib/browser-app-source.js', 'lib/swift-toolchain.js']
      .flatMap(from => filesBelow(fs, path.join(root, ...from.split('/')), { skip: relative => relative.endsWith('/.DS_Store') })),
  ];
  return files.map(file => ({ label: path.relative(root, file).split(path.sep).join('/'), file }))
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

// The hash of the source folder `root`, or null when the app source is not complete there (no package.json or main/index.js, a file that cannot be read).
function browserAppSourceHash({ root = ROOT, fs = nodeFs } = {}) {
  try {
    fs.statSync(path.join(root, 'package.json'));
    fs.statSync(path.join(root, 'main', 'index.js'));
    const hash = crypto.createHash('sha256');
    for (const { label, file } of sourceInputs({ root, fs })) {
      const bytes = fs.readFileSync(file);
      hash.update(`${label}\n${bytes.length}\n`);
      hash.update(bytes);
      hash.update('\n');
    }
    return hash.digest('hex');
  } catch { return null; }
}

// The `pgrep -f` pattern of the main process of the app bundle at `bundle` (its helper processes have other paths).
const runningPattern = bundle => `^${path.join(bundle, 'Contents', 'MacOS', APP_NAME).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`;

module.exports = { INFO_KEY, APP_NAME, PACKAGE_IGNORE, sourceInputs, browserAppSourceHash, runningPattern };
