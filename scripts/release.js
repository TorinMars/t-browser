#!/usr/bin/env node
// Makes a release of T-Agent Browser: the version commit, its annotated tag, the push and a GitHub Release with the note. No files are attached.
//   node scripts/release.js <X.Y.Z | patch | minor | major> "<note>"
//   node scripts/release.js <X.Y.Z | patch | minor | major> "<note>" --dry-run [--skip-tests]
//   node scripts/release.js --publish-only X.Y.Z
// --dry-run does the local steps in a temporary folder and prints what a real run would do; it changes nothing here, in git or on GitHub.
// --publish-only is for a release whose tag is pushed but whose GitHub Release is missing or still a draft. See
// docs/design/repository-and-releases.md.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPOSITORY = 'TorinMars/t-browser';
const CO_AUTHOR = 'Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>';
const RECENT_HEADING = '## Recent versions';
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const VERSION_FILES = ['package.json', 'package-lock.json', 'DESIGN.md'];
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

// ---- git and GitHub ------------------------------------------------------------------------------------------------------------------------

function exec(file, args, options = {}) {
  try {
    return childProcess.execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...options }).trim();
  } catch (error) {
    throw new ReleaseError(`${file} ${args.join(' ')} failed: ${String(error.stderr || error.message).trim()}`);
  }
}
const git = (root, ...args) => exec('git', ['-C', root, ...args]);
// The GitHub Release of the tag as { isDraft }, or null when there is none.
function findRelease(root, tag) {
  try {
    return JSON.parse(exec('gh', ['release', 'view', tag, '--repo', REPOSITORY, '--json', 'isDraft'], { cwd: root }));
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

// Makes the GitHub Release of the pushed tag, with the note and no files. One that is there stays as it is; a draft is published.
function publish({ root, version, note, log }) {
  const tag = `v${version}`;
  const release = findRelease(root, tag);
  if (!release) {
    log(`Creating the GitHub Release ${tag}`);
    exec('gh', ['release', 'create', tag, '--repo', REPOSITORY, '--verify-tag', '--title', `T-Agent Browser ${version}`, '--notes', note], { cwd: root });
  } else if (release.isDraft) exec('gh', ['release', 'edit', tag, '--repo', REPOSITORY, '--draft=false'], { cwd: root });
  log(`Released ${version}: https://github.com/${REPOSITORY}/releases/tag/${tag}`);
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
  publish({ root, version, note: noteOfTag(root, version), log });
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
    log(git(clone, 'show', '--stat', '--format=commit message:%n%B', 'HEAD'));
    log(git(clone, 'diff', 'HEAD~1', '--', 'package.json', 'DESIGN.md'));
    log(`Dry run: nothing was changed. A real run would commit the above, tag v${version}, push both to origin main and create the GitHub Release `
      + `v${version} on ${REPOSITORY} ("T-Agent Browser ${version}", text: ${note}).`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function realRelease({ root, version, note, log }) {
  const tag = `v${version}`;
  const before = git(root, 'rev-parse', 'HEAD');
  try {
    commitVersion(root, version, note);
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
    publish({ root, version, note, log });
  } catch (error) {
    refuse(`The GitHub Release was not made: ${error.message}\nThe commit and the tag are pushed. Finish with: node scripts/release.js --publish-only ${version}`);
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
module.exports = { REPOSITORY, ReleaseError, compareVersions, nextVersion, parseArgs, addRecentVersion, setVersion, commitVersion, publish, main };
