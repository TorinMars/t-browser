// scripts/sync-from-t-agent.js: checking and updating the copies of t-agent files. The cases use temporary folders in place of t-agent and of this
// repository. The last case compares the real copies with a real t-agent checkout and only reads it; it needs T_AGENT_DIR.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { COPIES, compare, describe, outOfDate, sync, main } = require('../scripts/sync-from-t-agent');
const { T_AGENT_DIR, skipTAgent } = require('./helpers/t-agent');

const COMMIT = 'a'.repeat(40);
const README = `# Copies\n\nTaken from t-agent commit \`${'0'.repeat(40)}\`.\n`;

const write = (dir, name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const readText = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');
const sources = () => [
  ...COPIES.files,
  { from: 'lib/browser-shared/gate.js', to: 'shared/gate.js' },
  { from: 'lib/browser-shared/wire.js', to: 'shared/wire.js' },
];

// A stand-in for t-agent and one for this repository, with every copy equal to its source.
function folders(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-copies-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const from = path.join(base, 't-agent');
  const root = path.join(base, 'browser');
  for (const entry of sources()) {
    write(from, entry.from, `// ${entry.from}\n`);
    write(root, entry.to, `// ${entry.from}\n`);
  }
  write(root, COPIES.readme, README);
  return { from, root };
}

// Runs the command line with its output collected.
function run(argv, options) {
  const out = [];
  const code = main(argv, { env: {}, log: line => out.push(line), error: line => out.push(line), ...options });
  return { code, out: out.join('\n') };
}

// Makes `dir` a git repository with one commit and returns the commit.
function commitAll(dir) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => childProcess.execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env }).trim();
  git('init', '--quiet');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'one');
  return git('rev-parse', 'HEAD');
}

test('the list names every file under shared/ and vendor/t-agent/ of this repository', () => {
  const root = path.join(__dirname, '..');
  for (const entry of COPIES.files) assert.ok(fs.existsSync(path.join(root, entry.to)), entry.to);
  const listed = new Set([...COPIES.files.map(e => e.to), COPIES.readme]);
  const vendored = fs.readdirSync(path.join(root, 'vendor'), { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.')).map(e => path.relative(root, path.join(e.parentPath, e.name)));
  assert.deepEqual(vendored.filter(name => !listed.has(name)), []);
});

test('copies that equal their sources are in date', t => {
  const { from, root } = folders(t);
  assert.equal(outOfDate(compare({ from, root })), false);
});

test('a changed, a missing, a new and a removed file are each reported, and check changes nothing', t => {
  const { from, root } = folders(t);
  write(from, 'public/js/i18n.js', 'changed\n');
  fs.rmSync(path.join(root, 'shared/recorder-page.js'));
  write(from, 'lib/browser-shared/added.js', 'added\n');
  fs.rmSync(path.join(from, 'lib/browser-shared/wire.js'));
  commitAll(from);

  const result = compare({ from, root });
  assert.deepEqual(result.differs.map(e => e.to), ['vendor/t-agent/public/js/i18n.js']);
  assert.deepEqual(result.missing.map(e => e.to), ['shared/recorder-page.js']);
  assert.deepEqual(result.added.map(e => e.to), ['shared/added.js']);
  assert.deepEqual(result.gone.map(e => e.to), ['shared/wire.js']);
  assert.equal(describe(result).length, 4);

  const { code, out } = run(['--check', '--from', from], { root });
  assert.equal(code, 1);
  assert.match(out, /differs: vendor\/t-agent\/public\/js\/i18n\.js/);
  assert.match(out, /out of date/);
  assert.equal(readText(root, 'shared/wire.js'), '// lib/browser-shared/wire.js\n');
  assert.equal(fs.existsSync(path.join(root, 'shared/added.js')), false);
  assert.equal(readText(root, COPIES.readme), README);
});

test('sync writes, adds and removes the copies and updates the commit line', t => {
  const { from, root } = folders(t);
  write(from, 'public/js/i18n.js', 'changed\n');
  fs.rmSync(path.join(root, 'shared/recorder-page.js'));
  write(from, 'lib/browser-shared/added.js', 'added\n');
  fs.rmSync(path.join(from, 'lib/browser-shared/wire.js'));

  const done = sync({ from, root, commit: COMMIT });
  assert.deepEqual(done.written.sort(), ['shared/added.js', 'shared/recorder-page.js', 'vendor/t-agent/public/js/i18n.js']);
  assert.deepEqual(done.removed, ['shared/wire.js']);
  assert.equal(done.vendorChanged, true);
  assert.equal(readText(root, 'vendor/t-agent/public/js/i18n.js'), 'changed\n');
  assert.equal(readText(root, 'shared/added.js'), 'added\n');
  assert.equal(readText(root, COPIES.readme), README.replace('0'.repeat(40), COMMIT));
  assert.equal(outOfDate(compare({ from, root })), false);
});

test('the command line takes the commit from git, and T_AGENT_DIR when there is no --from', t => {
  const { from, root } = folders(t);
  write(from, 'lib/browser-shared/gate.js', 'changed\n');
  const commit = commitAll(from);

  const { code, out } = run([], { root, env: { T_AGENT_DIR: from } });
  assert.equal(code, 0, out);
  assert.match(out, /written: shared\/gate\.js/);
  assert.doesNotMatch(out, /build:browser-ui/, 'no vendor file changed');
  assert.match(readText(root, COPIES.readme), new RegExp(`commit \`${commit}\``));
  assert.equal(run(['--check', '--from', from], { root }).code, 0);

  write(from, 'scripts/h5-shell/theme.mjs', 'changed\n');
  assert.match(run(['--from', from], { root }).out, /npm run build:browser-ui/);
});

test('an import that reaches a file that is not vendored is reported', t => {
  const { from, root } = folders(t);
  write(from, 'scripts/h5-shell/PageTheme.jsx', "import { a } from './theme.mjs';\nimport {\n  b,\n} from './extra';\nimport '../side.mjs';\n");
  write(from, 'scripts/h5-shell/extra.mjs', 'export const b = 1;\n');
  commitAll(from);

  assert.deepEqual(compare({ from, root }).unvendored.map(e => e.imports), ['scripts/h5-shell/extra.mjs', 'scripts/side.mjs']);
  const { code, out } = run(['--from', from], { root });
  assert.equal(code, 1, 'the copy is written, but a person has to extend the list');
  assert.match(out, /not vendored: .*extra\.mjs/);
});

test('a source that t-agent no longer has keeps its copy and is reported', t => {
  const { from, root } = folders(t);
  fs.rmSync(path.join(from, 'scripts/h5-shell/motion.mjs'));
  const done = sync({ from, root, commit: COMMIT });
  assert.deepEqual(done.lost.map(e => e.to), ['vendor/t-agent/scripts/h5-shell/motion.mjs']);
  assert.ok(fs.existsSync(path.join(root, 'vendor/t-agent/scripts/h5-shell/motion.mjs')));
});

test('without a t-agent folder, or with a folder that is not t-agent, nothing is changed', t => {
  const { root } = folders(t);
  const none = run([], { root });
  assert.equal(none.code, 2);
  assert.match(none.out, /--from <dir> or set T_AGENT_DIR/);
  assert.equal(run(['--from', path.join(root, 'nowhere')], { root }).code, 2);
  assert.throws(() => sync({ from: root, root, commit: COMMIT }), /no folder lib\/browser-shared/);
  assert.equal(run(['--unknown'], { root }).code, 2);
  assert.equal(readText(root, 'shared/gate.js'), '// lib/browser-shared/gate.js\n');
  assert.equal(readText(root, COPIES.readme), README);
});

test('the copies of this repository equal their sources in t-agent', { skip: skipTAgent }, () => {
  assert.deepEqual(describe(compare({ from: T_AGENT_DIR })), []);
});
