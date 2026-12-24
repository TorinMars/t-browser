// ui/dist/ is build output that is committed (scripts/build-browser-ui.js): a file the build writes there must be in git, or a release archive
// is made without it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const git = (args, input) => childProcess.spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', input });
const top = git(['rev-parse', '--show-toplevel']);
const isWorkTree = top.status === 0 && fs.realpathSync(top.stdout.trim()) === fs.realpathSync(ROOT);

test('every file in ui/dist/ is tracked by git and matches no ignore rule', { skip: isWorkTree ? false : 'the repository folder is not a git work tree (an unpacked release archive)' }, () => {
  const onDisk = fs.readdirSync(path.join(ROOT, 'ui', 'dist'), { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory() && entry.name !== '.DS_Store')
    .map(entry => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  assert.ok(onDisk.length, 'ui/dist/ holds the built UI');
  const listed = git(['ls-files', '-z', '--', 'ui/dist']);
  assert.equal(listed.status, 0, listed.stderr);
  const tracked = new Set(listed.stdout.split('\0').filter(Boolean));
  assert.deepEqual(onDisk.filter(file => !tracked.has(file)), [], 'not tracked');
  // --no-index: a tracked file is checked against the rules too, as a new file beside it would be. Exit code 1 means no path matches.
  const ignored = git(['check-ignore', '--no-index', '--stdin', '-z'], onDisk.join('\0'));
  assert.deepEqual(ignored.stdout.split('\0').filter(Boolean), [], 'ignored');
  assert.equal(ignored.status, 1, ignored.stderr);
});
