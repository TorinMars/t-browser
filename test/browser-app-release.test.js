// The release script (scripts/release.js): its pure parts, and the local steps (version commit, tag, archive, pin) on a small repository in a
// temporary folder. No network, no push.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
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

test('the pin has exactly the agreed fields and is checked', () => {
  const pin = release.makePin({ version: '3.0.0', commit: 'a'.repeat(40), size: 5, sha256: 'b'.repeat(64), sourceHash: 'c'.repeat(64) });
  assert.deepEqual(Object.keys(pin), release.PIN_FIELDS);
  assert.deepEqual(pin, { repository: 'TorinMars/t-browser', version: '3.0.0', tag: 'v3.0.0', commit: 'a'.repeat(40), asset: 't-browser-3.0.0-src.tar.gz', size: 5, sha256: 'b'.repeat(64), source_hash: 'c'.repeat(64) });
  assert.deepEqual(release.pinProblems(pin), []);
  for (const wrong of [{ repository: 'x/y' }, { version: '3.0' }, { tag: '3.0.0' }, { commit: 'abc' }, { asset: 'a.tar.gz' }, { size: 0 }, { size: '5' }, { sha256: 'B'.repeat(64) }, { source_hash: null }, { extra: 1 }]) {
    assert.notEqual(release.pinProblems({ ...pin, ...wrong }).length, 0, JSON.stringify(wrong));
  }
  assert.throws(() => release.makePin({ version: '3.0.0', commit: 'a'.repeat(40), size: 5, sha256: 'b'.repeat(64), sourceHash: null }), /source_hash/);
  assert.equal(release.downloadUrl('3.0.0', pin.asset), 'https://github.com/TorinMars/t-browser/releases/download/v3.0.0/t-browser-3.0.0-src.tar.gz');
});

test('the version commit, its tag, the archive and the pin agree', () => {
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
    write('main/index.js', '// app\n');
    write('lib/browser-app-source.js', fs.readFileSync(path.join(ROOT, 'lib', 'browser-app-source.js'), 'utf8'));
    childProcess.execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git('add', '.');
    git('commit', '-q', '-m', 'Start');
    release.commitVersion(repo, '3.0.0', 'First release');
    assert.equal(git('log', '-1', '--format=%s'), 'First release in v3.0.0');
    assert.match(git('log', '-1', '--format=%B'), /\nCo-Authored-By: [^\n]+$/);
    assert.equal(git('cat-file', '-t', 'v3.0.0'), 'tag', 'an annotated tag');
    assert.equal(git('status', '--porcelain'), '');

    const out = path.join(dir, 'out');
    fs.mkdirSync(out);
    const { pin, archive, pinFile } = release.makeArtifacts({ repo, checkout: repo, version: '3.0.0', dir: out });
    assert.equal(pin.commit, git('rev-parse', 'HEAD'));
    assert.equal(pin.size, fs.statSync(archive).size);
    assert.equal(pin.sha256, crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'));
    assert.deepEqual(JSON.parse(fs.readFileSync(pinFile, 'utf8')), pin);

    // A checkout with other content than the tag is refused.
    write('main/index.js', '// changed\n');
    const other = path.join(dir, 'other');
    fs.mkdirSync(other);
    assert.throws(() => release.makeArtifacts({ repo, checkout: repo, version: '3.0.0', dir: other }), /source hash/);
  } finally {
    for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
