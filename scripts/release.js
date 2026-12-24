#!/usr/bin/env node
// Makes a release of T-Agent Browser: the version commit and tag, the source archive, its pin and the GitHub Release.
//   node scripts/release.js <X.Y.Z | patch | minor | major> "<note>"
//   node scripts/release.js <X.Y.Z | patch | minor | major> "<note>" --dry-run [--skip-tests]
//   node scripts/release.js --publish-only X.Y.Z
// --dry-run does the local steps in a temporary folder and prints what a real run would do; it changes nothing here, in git or on GitHub.
// --publish-only is for a release whose tag is pushed but whose GitHub Release is missing or incomplete: it makes the archive and the pin again,
// adds what is not there yet and checks the download. It never replaces an asset. See docs/design/repository-and-releases.md.
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPOSITORY = 'TorinMars/t-browser';
const CO_AUTHOR = 'Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>';
const RECENT_HEADING = '## Recent versions';
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const VERSION_FILES = ['package.json', 'package-lock.json', 'DESIGN.md'];
const PIN_FIELDS = ['repository', 'version', 'tag', 'commit', 'asset', 'size', 'sha256', 'source_hash'];
const USAGE = 'Usage: node scripts/release.js <X.Y.Z|patch|minor|major> "<note>" [--dry-run [--skip-tests]]\n       node scripts/release.js --publish-only X.Y.Z';

class ReleaseError extends Error {}
const refuse = message => { throw new ReleaseError(message); };

// ---- the pure parts ------------------------------------------------------------------------------------------------------------------------

const versionParts = version => {
  const match = VERSION.exec(String(version));
  return match ? match.slice(1).map(Number) : refuse(`Not a version of the form X.Y.Z: ${version}`);
};

// -1, 0 or 1.
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return 0;
}

// The version to release after `current`, for a target of the command line. It is always greater than `current`.
function nextVersion(current, target) {
  const [major, minor, patch] = versionParts(current);
  const next = target === 'major' ? `${major + 1}.0.0` : target === 'minor' ? `${major}.${minor + 1}.0` : target === 'patch' ? `${major}.${minor}.${patch + 1}` : target;
  if (compareVersions(next, current) <= 0) refuse(`${next} is not greater than the current version ${current}`);
  return next;
}

function parseArgs(argv) {
  const flags = new Set();
  const words = [];
  for (const arg of argv) {
    if (['--dry-run', '--skip-tests', '--publish-only'].includes(arg)) flags.add(arg);
    else if (arg.startsWith('-')) refuse(`Unknown argument: ${arg}\n${USAGE}`);
    else words.push(arg);
  }
  const dryRun = flags.has('--dry-run');
  const skipTests = flags.has('--skip-tests');
  if (skipTests && !dryRun) refuse('--skip-tests is only for --dry-run');
  if (flags.has('--publish-only')) {
    if (words.length !== 1 || dryRun) refuse(USAGE);
    versionParts(words[0]);
    return { publishOnly: true, version: words[0] };
  }
  if (words.length !== 2) refuse(USAGE);
  const [target, note] = words;
  if (!['major', 'minor', 'patch'].includes(target)) versionParts(target);
  if (!note.trim() || /[\r\n]/.test(note)) refuse('The note is one line of text');
  return { publishOnly: false, target, note: note.trim(), dryRun, skipTests };
}

// DESIGN.md with the line of this release at the end of its last section, "Recent versions". The section is made when it is not there.
function addRecentVersion(text, { version, date, note }) {
  const body = text.replace(/\s*$/, '');
  const line = `- **${version}** (${date}): ${note}`;
  const lines = body.split('\n');
  const at = lines.indexOf(RECENT_HEADING);
  if (at < 0) return `${body}\n\n${RECENT_HEADING}\n\n${line}\n`;
  if (lines.slice(at + 1).some(other => /^#{1,2} /.test(other))) refuse(`"${RECENT_HEADING.slice(3)}" must be the last section of DESIGN.md`);
  if (lines.slice(at + 1).some(other => other.startsWith(`- **${version}**`))) refuse(`DESIGN.md already has a line for ${version}`);
  return `${body}\n${lines.length === at + 1 ? '\n' : ''}${line}\n`;
}

// The texts of package.json and package-lock.json with the new version (the lock file has it twice).
function setVersion({ packageJson, packageLock }, version) {
  const manifest = JSON.parse(packageJson);
  const lock = JSON.parse(packageLock);
  if (typeof manifest.version !== 'string') refuse('package.json has no version');
  if (typeof lock.version !== 'string' || typeof lock.packages?.['']?.version !== 'string') refuse('package-lock.json does not have its two version fields');
  manifest.version = version;
  lock.version = version;
  lock.packages[''].version = version;
  const write = value => `${JSON.stringify(value, null, 2)}\n`;
  return { packageJson: write(manifest), packageLock: write(lock) };
}

const assetNames = version => ({ archive: `t-browser-${version}-src.tar.gz`, pin: `t-browser-${version}.pin.json` });
const downloadUrl = (version, name) => `https://github.com/${REPOSITORY}/releases/download/v${version}/${name}`;

// What is wrong with a pin, as a list of sentences; empty when it is right.
function pinProblems(pin) {
  if (!pin || typeof pin !== 'object') return ['the pin is not an object'];
  const problems = [];
  const keys = Object.keys(pin);
  if (keys.length !== PIN_FIELDS.length || PIN_FIELDS.some(field => !keys.includes(field))) problems.push(`its fields must be ${PIN_FIELDS.join(', ')}`);
  const check = (ok, sentence) => { if (!ok) problems.push(sentence); };
  check(pin.repository === REPOSITORY, `repository must be ${REPOSITORY}`);
  check(VERSION.test(pin.version), 'version must be X.Y.Z');
  check(pin.tag === `v${pin.version}`, 'tag must be v and the version');
  check(/^[0-9a-f]{40}$/.test(pin.commit), 'commit must be 40 hex digits');
  check(pin.asset === assetNames(pin.version).archive, 'asset must be the name of the source archive');
  check(Number.isSafeInteger(pin.size) && pin.size > 0, 'size must be a positive whole number');
  check(/^[0-9a-f]{64}$/.test(pin.sha256), 'sha256 must be 64 hex digits');
  check(/^[0-9a-f]{64}$/.test(pin.source_hash), 'source_hash must be 64 hex digits');
  return problems;
}

function makePin({ version, commit, size, sha256, sourceHash }) {
  const pin = { repository: REPOSITORY, version, tag: `v${version}`, commit, asset: assetNames(version).archive, size, sha256, source_hash: sourceHash };
  const problems = pinProblems(pin);
  if (problems.length) refuse(`The pin is not right: ${problems.join('; ')}`);
  return pin;
}

// ---- git, the archive and GitHub -----------------------------------------------------------------------------------------------------------

function exec(file, args, options = {}) {
  try {
    return childProcess.execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...options }).trim();
  } catch (error) {
    throw new ReleaseError(`${file} ${args.join(' ')} failed: ${String(error.stderr || error.message).trim()}`);
  }
}
const git = (root, ...args) => exec('git', ['-C', root, ...args]);
const sha256File = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The source archive of the tag and its pin, made in `dir`. The hash of the unpacked archive must equal the hash of `checkout`, a clean checkout
// of the same tag. The hash is computed by the module of the archive itself, which is what a build of that version uses.
function makeArtifacts({ repo, checkout, version, dir }) {
  const names = assetNames(version);
  const archive = path.join(dir, names.archive);
  git(repo, 'archive', '--format=tar.gz', `--prefix=t-browser-${version}/`, '-o', archive, `refs/tags/v${version}`);
  const unpacked = fs.mkdtempSync(path.join(dir, 'unpacked-'));
  exec('tar', ['-xzf', archive, '-C', unpacked]);
  const top = path.join(unpacked, `t-browser-${version}`);
  const found = JSON.parse(fs.readFileSync(path.join(top, 'package.json'), 'utf8')).version;
  if (found !== version) refuse(`The tag v${version} has version ${found} in package.json`);
  const { browserAppSourceHash } = require(path.join(top, 'lib', 'browser-app-source.js'));
  const sourceHash = browserAppSourceHash({ root: top });
  const expected = browserAppSourceHash({ root: checkout });
  if (!sourceHash || sourceHash !== expected) refuse(`The source hash of the unpacked archive (${sourceHash}) is not that of the checkout (${expected})`);
  const pin = makePin({ version, commit: git(repo, 'rev-parse', `refs/tags/v${version}^{commit}`), size: fs.statSync(archive).size, sha256: sha256File(archive), sourceHash });
  const pinFile = path.join(dir, names.pin);
  fs.writeFileSync(pinFile, `${JSON.stringify(pin, null, 2)}\n`);
  return { pin, archive, pinFile };
}

// The GitHub Release of the tag as { isDraft, assets: [{ name }] }, or null when there is none.
function findRelease(root, tag) {
  try {
    return JSON.parse(exec('gh', ['release', 'view', tag, '--repo', REPOSITORY, '--json', 'isDraft,assets'], { cwd: root }));
  } catch (error) {
    if (/release not found/i.test(error.message)) return null;
    throw error;
  }
}

// The commit the tag of that name has on origin, or '' when origin has no such tag.
function remoteTagCommit(root, tag) {
  const lines = git(root, 'ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split('\n').filter(Boolean).map(line => line.split('\t'));
  return (lines.find(line => line[1].endsWith('^{}')) || lines[0] || [''])[0];
}

const download = (url, to) => exec('curl', ['-fsSL', '--retry', '6', '--retry-all-errors', '--retry-delay', '5', '-o', to, url]);

// Puts the assets on the GitHub Release of the pushed tag (made when it is not there) and checks what the public address gives.
function publish({ root, version, note, artifacts, dir, log }) {
  const tag = `v${version}`;
  const names = assetNames(version);
  const release = findRelease(root, tag);
  if (!release) {
    log(`Creating the GitHub Release ${tag}`);
    exec('gh', ['release', 'create', tag, artifacts.archive, artifacts.pinFile, '--repo', REPOSITORY, '--verify-tag', '--title', `T-Agent Browser ${version}`, '--notes', note], { cwd: root });
  } else {
    const present = new Set(release.assets.map(asset => asset.name));
    // An asset that is there stays: it only has to be the same as what the tag gives.
    for (const [name, file] of [[names.archive, artifacts.archive], [names.pin, artifacts.pinFile]]) {
      if (!present.has(name)) {
        log(`Uploading ${name}`);
        exec('gh', ['release', 'upload', tag, file, '--repo', REPOSITORY], { cwd: root });
        continue;
      }
      const copy = fs.mkdtempSync(path.join(dir, 'asset-'));
      exec('gh', ['release', 'download', tag, '--repo', REPOSITORY, '--pattern', name, '--dir', copy], { cwd: root });
      if (sha256File(path.join(copy, name)) !== sha256File(file)) refuse(`The release already has another ${name}. Assets are not replaced.`);
    }
    if (release.isDraft) exec('gh', ['release', 'edit', tag, '--repo', REPOSITORY, '--draft=false'], { cwd: root });
  }
  const url = downloadUrl(version, names.archive);
  log(`Checking the download of ${url}`);
  const copy = path.join(dir, 'downloaded.tar.gz');
  download(url, copy);
  if (sha256File(copy) !== artifacts.pin.sha256) refuse(`The archive at ${url} does not have the SHA-256 of the pin`);
}

// The first line of the release commit is "<note> in vX.Y.Z"; this is the note again.
function noteOfTag(root, version) {
  const subject = git(root, 'log', '-1', '--format=%s', `refs/tags/v${version}^{commit}`);
  const ending = ` in v${version}`;
  if (!subject.endsWith(ending)) refuse(`The commit of v${version} is not a release commit: "${subject}"`);
  return subject.slice(0, -ending.length);
}

const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 't-browser-release-'));

// A clone of `root` in `dir`, at `ref`. It only reads `root`.
function cloneAt(root, dir, ref) {
  const clone = path.join(dir, 'checkout');
  exec('git', ['clone', '-q', '--no-hardlinks', root, clone]);
  if (ref) git(clone, 'checkout', '-q', ref);
  return clone;
}

function publishOnly({ root, version, log }) {
  const tag = `v${version}`;
  const commit = git(root, 'rev-parse', `refs/tags/${tag}^{commit}`);
  const remote = remoteTagCommit(root, tag);
  if (remote !== commit) refuse(remote ? `The tag ${tag} on origin is another commit than here` : `origin has no tag ${tag}; push it first: git push origin refs/tags/${tag}`);
  const note = noteOfTag(root, version);
  const dir = temporary();
  try {
    const artifacts = makeArtifacts({ repo: root, checkout: cloneAt(root, dir, `refs/tags/${tag}`), version, dir });
    publish({ root, version, note, artifacts, dir, log });
    log(JSON.stringify(artifacts.pin, null, 2));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Every reason not to release. Returns the new version. A dry run does not fetch: it asks origin for its main instead.
function preflight({ root, target, dryRun, skipTests, log }) {
  if (git(root, 'status', '--porcelain')) refuse('The working tree is not clean');
  if (git(root, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'main') refuse('The current branch is not main');
  let upstream;
  if (dryRun) upstream = git(root, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0];
  else {
    git(root, 'fetch', 'origin');
    upstream = git(root, 'rev-parse', 'refs/remotes/origin/main');
  }
  if (git(root, 'rev-parse', 'HEAD') !== upstream) refuse('main is not equal to origin/main');
  const version = nextVersion(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, target);
  const tag = `v${version}`;
  if (git(root, 'tag', '--list', tag) || remoteTagCommit(root, tag)) refuse(`The tag ${tag} exists already`);
  if (findRelease(root, tag)) refuse(`The GitHub release ${tag} exists already`);
  const check = (file, args) => {
    log(`Running ${file} ${args.join(' ')}`);
    const result = childProcess.spawnSync(file, args, { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) refuse(`${file} ${args.join(' ')} failed`);
  };
  check(process.execPath, ['scripts/build-browser-ui.js', '--check']);
  if (skipTests) log('npm test is skipped (--skip-tests)');
  else check('npm', ['test']);
  return version;
}

// Writes the version files of `root`, commits them and makes the annotated tag.
function commitVersion(root, version, note) {
  const file = name => path.join(root, name);
  const read = name => fs.readFileSync(file(name), 'utf8');
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
  const design = addRecentVersion(read('DESIGN.md'), { version, date, note });
  const next = setVersion({ packageJson: read('package.json'), packageLock: read('package-lock.json') }, version);
  fs.writeFileSync(file('package.json'), next.packageJson);
  fs.writeFileSync(file('package-lock.json'), next.packageLock);
  fs.writeFileSync(file('DESIGN.md'), design);
  git(root, 'add', ...VERSION_FILES);
  git(root, 'commit', '-q', '-m', `${note} in v${version}`, '-m', CO_AUTHOR);
  git(root, 'tag', '-a', `v${version}`, '-m', `T-Agent Browser ${version}`);
}

function dryRunRelease({ root, version, note, log }) {
  const dir = temporary();
  try {
    const clone = cloneAt(root, dir);
    commitVersion(clone, version, note);
    const artifacts = makeArtifacts({ repo: clone, checkout: clone, version, dir });
    log(git(clone, 'show', '--stat', '--format=commit message:%n%B', 'HEAD'));
    log(git(clone, 'diff', 'HEAD~1', '--', 'package.json', 'DESIGN.md'));
    log(JSON.stringify(artifacts.pin, null, 2));
    log(`Dry run: nothing was changed. A real run would commit the above, tag v${version}, push both to origin main, create the GitHub Release `
      + `v${version} on ${REPOSITORY} ("T-Agent Browser ${version}", text: ${note}) with ${assetNames(version).archive} and ${assetNames(version).pin}, `
      + 'and check the download. The commit, size and SHA-256 of a real run differ, because its commit has another time.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function realRelease({ root, version, note, log }) {
  const tag = `v${version}`;
  const before = git(root, 'rev-parse', 'HEAD');
  const finish = `The commit and the tag are pushed. Finish with: node scripts/release.js --publish-only ${version}`;
  const dir = temporary();
  try {
    // Everything that can be checked here is checked before anything is pushed.
    let artifacts;
    try {
      commitVersion(root, version, note);
      artifacts = makeArtifacts({ repo: root, checkout: root, version, dir });
    } catch (error) {
      // Takes back only what this run wrote: its tag, its commit and the three files.
      if (git(root, 'tag', '--list', tag)) git(root, 'tag', '-d', tag);
      git(root, 'reset', '-q', '--soft', before);
      git(root, 'checkout', '-q', before, '--', ...VERSION_FILES);
      refuse(`Nothing was released, and the local commit and tag are taken back. ${error.message}`);
    }
    try {
      git(root, 'push', '--atomic', 'origin', 'HEAD:refs/heads/main', `refs/tags/${tag}`);
    } catch (error) {
      refuse(`The push failed: ${error.message}\nSee whether origin has the tag: git ls-remote --tags origin ${tag}\n`
        + `If it has, finish with: node scripts/release.js --publish-only ${version}\n`
        + `If it has not, take the local release back and start again: git tag -d ${tag} && git reset --keep ${before}`);
    }
    try {
      publish({ root, version, note, artifacts, dir, log });
      log(JSON.stringify(artifacts.pin, null, 2));
      log(`Released ${version}: https://github.com/${REPOSITORY}/releases/tag/${tag}`);
    } catch (error) {
      refuse(`The GitHub Release or download check step failed: ${error.message}\n${finish}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function main(argv, { root = ROOT, log = console.log, error = console.error } = {}) {
  try {
    const args = parseArgs(argv);
    if (args.publishOnly) publishOnly({ root, version: args.version, log });
    else {
      const version = preflight({ root, ...args, log });
      (args.dryRun ? dryRunRelease : realRelease)({ root, version, note: args.note, log });
    }
    return 0;
  } catch (failure) {
    error(failure instanceof ReleaseError ? failure.message : failure.stack);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { REPOSITORY, PIN_FIELDS, ReleaseError, compareVersions, nextVersion, parseArgs, addRecentVersion, setVersion, assetNames, downloadUrl, pinProblems, makePin, commitVersion, makeArtifacts, main };
