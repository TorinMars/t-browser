// The release script (scripts/release.js): its pure parts, the local steps (version commit, tag) on a small repository in a temporary folder, and
// the GitHub Release with a stand-in `gh`. No network, no push.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const release = require('../scripts/release');

const ROOT = path.resolve(__dirname, '..');

test('versions compare as numbers, and the next one must be greater', () => {
  assert.equal(release.compareVersions('3.0.0', '2.343.0'), 1);
  assert.equal(release.compareVersions('2.9.0', '2.10.0'), -1);
  assert.equal(release.compareVersions('3.0.0', '3.0.0'), 0);
  assert.equal(release.nextVersion('2.343.0', '3.0.0'), '3.0.0');
  assert.equal(release.nextVersion('3.1.4', 'patch'), '3.1.5');
  assert.equal(release.nextVersion('3.1.4', 'minor'), '3.2.0');
  assert.equal(release.nextVersion('3.1.4', 'major'), '4.0.0');
  for (const target of ['3.1.4', '3.0.9', '3.1', 'v3.2.0', '03.2.0', '3.2.0-rc', 'next']) assert.throws(() => release.nextVersion('3.1.4', target), release.ReleaseError, target);
});

test('the command line', () => {
  assert.deepEqual(release.parseArgs(['patch', ' A note ']), { publishOnly: false, target: 'patch', note: 'A note', dryRun: false, skipTests: false });
  assert.deepEqual(release.parseArgs(['--dry-run', '3.0.0', 'A note', '--skip-tests']), { publishOnly: false, target: '3.0.0', note: 'A note', dryRun: true, skipTests: true });
  assert.deepEqual(release.parseArgs(['--publish-only', '3.0.0']), { publishOnly: true, version: '3.0.0' });
  for (const argv of [[], ['patch'], ['patch', ''], ['patch', 'two\nlines'], ['patch', 'a', 'b'], ['soon', 'A note'], ['patch', 'A note', '--skip-tests'],
    ['patch', 'A note', '--force'], ['--publish-only'], ['--publish-only', 'patch'], ['--publish-only', '3.0.0', '--dry-run']]) {
    assert.throws(() => release.parseArgs(argv), release.ReleaseError, JSON.stringify(argv));
  }
});

test('"Recent versions" is made once and stays the last section', () => {
  const entry = { version: '3.0.0', date: '2026-12-24', note: 'First' };
  const first = release.addRecentVersion('# Design\n\n## Paths\n\nText.\n', entry);
  assert.equal(first, '# Design\n\n## Paths\n\nText.\n\n## Recent versions\n\n- **3.0.0** (2026-12-24): First\n');
  const second = release.addRecentVersion(first, { version: '3.0.1', date: '2026-12-25', note: 'Second' });
  assert.equal(second, `${first}- **3.0.1** (2026-12-25): Second\n`);
  assert.equal(release.addRecentVersion('# Design\n\n## Recent versions\n', entry), '# Design\n\n## Recent versions\n\n- **3.0.0** (2026-12-24): First\n');
  assert.throws(() => release.addRecentVersion(first, entry), /already has a line/);
  assert.throws(() => release.addRecentVersion(`${first}\n## More\n`, { ...entry, version: '3.0.1' }), /last section/);
});

test('the version goes into package.json and both fields of package-lock.json, and nothing else changes', () => {
  const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
  const texts = { packageJson: read('package.json'), packageLock: read('package-lock.json') };
  const current = JSON.parse(texts.packageJson).version;
  const next = release.setVersion(texts, '99.0.0');
  assert.equal(JSON.parse(next.packageLock).packages[''].version, '99.0.0');
  assert.equal(JSON.parse(next.packageLock).version, '99.0.0');
  assert.equal(next.packageJson, texts.packageJson.replace(`"version": "${current}"`, '"version": "99.0.0"'));
  assert.equal(next.packageLock, texts.packageLock.replaceAll(`"name": "t-agent-browser",\n      "version": "${current}"`, '"name": "t-agent-browser",\n      "version": "99.0.0"')
    .replace(`"version": "${current}"`, '"version": "99.0.0"'));
  assert.throws(() => release.setVersion({ packageJson: texts.packageJson, packageLock: '{}' }, '99.0.0'), release.ReleaseError);
});

test('the version commit has the release files and an annotated tag', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-release-test-')));
  // The identity of the commits of this temporary repository, for a computer without one (a CI runner).
  const names = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  const before = Object.fromEntries(names.map(name => [name, process.env[name]]));
  for (const name of names) process.env[name] = name.endsWith('EMAIL') ? 'test@example.invalid' : 'Test';
  try {
    const repo = path.join(dir, 'repo');
    const git = (...args) => childProcess.execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    const write = (name, text) => {
      fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      fs.writeFileSync(path.join(repo, name), text);
    };
    write('package.json', '{\n  "name": "app",\n  "version": "2.0.0"\n}\n');
    write('package-lock.json', JSON.stringify({ name: 'app', version: '2.0.0', packages: { '': { version: '2.0.0' } } }));
    write('DESIGN.md', '# Design\n');
    childProcess.execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git('add', '.');
    git('commit', '-q', '-m', 'Start');
    release.commitVersion(repo, '3.0.0', 'First release');
    assert.equal(git('log', '-1', '--format=%s'), 'First release in v3.0.0');
    assert.match(git('log', '-1', '--format=%B'), /\nCo-Authored-By: [^\n]+$/);
    assert.equal(git('cat-file', '-t', 'v3.0.0'), 'tag', 'an annotated tag');
    assert.equal(git('status', '--porcelain'), '');
    assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['DESIGN.md', 'package-lock.json', 'package.json']);
  } finally {
    for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the GitHub Release has the note and no files; a draft is published, and one that is there stays', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-release-test-')));
  const before = process.env.PATH;
  try {
    const calls = path.join(dir, 'calls.jsonl');
    const gh = path.join(dir, 'gh');
    // `release view` answers with the file "release", or "release not found" without it; every call is recorded.
    fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('fs'); const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(argv) + '\\n');
if (argv[1] === 'view') { try { process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(dir, 'release'))}, 'utf8')); } catch { console.error('release not found'); process.exit(1); } }
`);
    fs.chmodSync(gh, 0o755);
    process.env.PATH = `${dir}:${before}`;
    const run = found => {
      fs.rmSync(calls, { force: true });
      if (found) fs.writeFileSync(path.join(dir, 'release'), JSON.stringify(found));
      release.publish({ root: dir, version: '3.1.0', note: 'A note', log: () => {} });
      return fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).slice(1);
    };
    assert.deepEqual(run(null), [['release', 'create', 'v3.1.0', '--repo', 'TorinMars/t-browser', '--verify-tag', '--title', 'T-Agent Browser 3.1.0', '--notes', 'A note']]);
    assert.deepEqual(run({ isDraft: true }), [['release', 'edit', 'v3.1.0', '--repo', 'TorinMars/t-browser', '--draft=false']]);
    assert.deepEqual(run({ isDraft: false }), []);
  } finally {
    process.env.PATH = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
