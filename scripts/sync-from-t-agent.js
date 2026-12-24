#!/usr/bin/env node
// Checks and updates the files of this repository that are copies of files t-agent owns (shared/ and vendor/t-agent/).
//   node scripts/sync-from-t-agent.js --check --from <t-agent checkout>   changes nothing; fails when a copy is out of date
//   node scripts/sync-from-t-agent.js --from <t-agent checkout>           writes the copies and the commit line of vendor/t-agent/README.md
// Without --from the folder is T_AGENT_DIR. `npm run check:t-agent` and `npm run sync:t-agent` run this file.
// The t-agent folder is only read: file contents and `git rev-parse HEAD`. The contents come from its working tree, so sync from a checkout
// without uncommitted changes to these files, or the commit line will not describe them.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

// What is copied. Paths are `from` in t-agent and `to` here, with forward slashes.
const COPIES = {
  // Whole folders: a file added to or removed from the one in t-agent is added or removed here.
  folders: [{ from: 'lib/browser-shared', to: 'shared' }],
  // Single files.
  files: [
    { from: 'extensions/chrome/page.js', to: 'shared/recorder-page.js' },
    ...[
      'scripts/h5-shell/Icons.jsx', 'scripts/h5-shell/PageTheme.jsx', 'scripts/h5-shell/theme.mjs', 'scripts/h5-shell/motion.mjs',
      'public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js',
    ].map(file => ({ from: file, to: `vendor/t-agent/${file}` })),
  ],
  readme: 'vendor/t-agent/README.md',
};

const COMMIT_LINE = /(Taken from t-agent commit `)([0-9a-f]+)(`)/;

const read = file => { try { return fs.readFileSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

// The files under `dir`, as sorted relative paths; hidden files (.DS_Store) are left out. A folder that is not there has none.
function listFiles(dir, prefix = '') {
  let entries;
  try { entries = fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return entries.filter(entry => !entry.name.startsWith('.')).flatMap(entry => {
    const name = path.posix.join(prefix, entry.name);
    return entry.isDirectory() ? listFiles(dir, name) : [name];
  }).sort();
}

// The relative specifiers a module imports, re-exports or requires.
function localImports(source) {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/g;
  return [...source.matchAll(pattern)].map(match => match[2]);
}

// The files of t-agent that the copied .jsx and .mjs files import and that are not copied, as [{ file, imports }] (paths in t-agent).
function unvendoredImports(from, copies) {
  const vendored = new Set(copies.files.map(entry => entry.from));
  const found = [];
  for (const file of vendored) {
    if (!/\.(jsx|mjs)$/.test(file)) continue;
    const source = read(path.join(from, file));
    if (!source) continue;
    for (const specifier of localImports(source.toString('utf8'))) {
      const target = path.posix.join(path.posix.dirname(file), specifier);
      const reached = ['', '.mjs', '.js', '.jsx', '.json', '/index.js', '/index.mjs', '/index.jsx']
        .map(end => target + end).find(name => fs.statSync(path.join(from, name), { throwIfNoEntry: false })?.isFile()) || target;
      if (!vendored.has(reached)) found.push({ file, imports: reached });
    }
  }
  return found;
}

// Compares the copies under `root` with the t-agent folder `from`. Every entry is { from, to }.
//   differs: the two have other bytes          missing: a single file that is not here
//   added:   in a folder of t-agent, not here  gone:    in a folder here, no longer in t-agent
//   lost:    a single file that is no longer in t-agent (it is never removed here: the build needs it)
function compare({ from, root = ROOT, copies = COPIES }) {
  const result = { differs: [], missing: [], added: [], gone: [], lost: [], unvendored: [] };
  const single = new Set(copies.files.map(entry => entry.to));
  const one = (entry, absent) => {
    const source = read(path.join(from, entry.from));
    const copy = read(path.join(root, entry.to));
    if (!source) result.lost.push(entry);
    else if (!copy) result[absent].push(entry);
    else if (!source.equals(copy)) result.differs.push(entry);
  };
  for (const folder of copies.folders) {
    // A wrong --from must not look like a t-agent that removed every file.
    if (!fs.statSync(path.join(from, folder.from), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`${from} has no folder ${folder.from}: is it a t-agent checkout?`);
    }
    const theirs = listFiles(path.join(from, folder.from));
    const entry = name => ({ from: `${folder.from}/${name}`, to: `${folder.to}/${name}` });
    for (const name of theirs) one(entry(name), 'added');
    for (const name of listFiles(path.join(root, folder.to))) {
      if (!theirs.includes(name) && !single.has(`${folder.to}/${name}`)) result.gone.push(entry(name));
    }
  }
  for (const entry of copies.files) one(entry, 'missing');
  result.unvendored = unvendoredImports(from, copies);
  return result;
}

const outOfDate = result => Object.values(result).some(list => list.length > 0);

// One line for each thing that is out of date.
function describe(result) {
  return [
    ...result.differs.map(e => `differs: ${e.to} (t-agent ${e.from})`),
    ...result.missing.map(e => `missing: ${e.to} (t-agent ${e.from})`),
    ...result.added.map(e => `new in t-agent, not here: ${e.from} (would be ${e.to})`),
    ...result.gone.map(e => `gone from t-agent, still here: ${e.to} (was ${e.from})`),
    ...result.lost.map(e => `gone from t-agent: ${e.from}, the source of ${e.to}; the list in scripts/sync-from-t-agent.js needs a change`),
    ...result.unvendored.map(e => `not vendored: t-agent ${e.file} imports ${e.imports}; add it to the list in scripts/sync-from-t-agent.js`),
  ];
}

// The commit `from` is at.
function headCommit(from) {
  return childProcess.execFileSync('git', ['-C', from, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// The commit named in the README of the copies under `root`, or '' when there is none.
function recordedCommit({ root = ROOT, copies = COPIES } = {}) {
  return read(path.join(root, copies.readme))?.toString('utf8').match(COMMIT_LINE)?.[2] || '';
}

// Writes the copies and the commit line. `lost` and `unvendored` in the result are left for a person to solve.
function sync({ from, root = ROOT, copies = COPIES, commit = headCommit(from) }) {
  const result = compare({ from, root, copies });
  const readme = path.join(root, copies.readme);
  const text = fs.readFileSync(readme, 'utf8');
  if (!COMMIT_LINE.test(text)) throw new Error(`${copies.readme} has no line "Taken from t-agent commit \`...\`"`);
  const written = [...result.differs, ...result.missing, ...result.added];
  for (const entry of written) {
    fs.mkdirSync(path.dirname(path.join(root, entry.to)), { recursive: true });
    fs.writeFileSync(path.join(root, entry.to), fs.readFileSync(path.join(from, entry.from)));
  }
  for (const entry of result.gone) fs.rmSync(path.join(root, entry.to));
  fs.writeFileSync(readme, text.replace(COMMIT_LINE, `$1${commit}$3`));
  return {
    written: written.map(e => e.to),
    removed: result.gone.map(e => e.to),
    vendorChanged: written.some(e => e.to.startsWith('vendor/')),
    lost: result.lost,
    unvendored: result.unvendored,
    commit,
  };
}

// The command line. Returns the exit code: 0 in date, 1 out of date (or something is left to do by hand), 2 it could not run.
function main(argv, { env = process.env, root = ROOT, log = console.log, error = console.error } = {}) {
  let check = false;
  let from = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') check = true;
    else if (argv[i] === '--from' && argv[i + 1]) from = argv[++i];
    else { error(`Unknown or incomplete argument: ${argv[i]}. Usage: node scripts/sync-from-t-agent.js [--check] [--from <dir>]`); return 2; }
  }
  from = from || env.T_AGENT_DIR || '';
  if (!from) { error('No t-agent folder: pass --from <dir> or set T_AGENT_DIR to a checkout of the t-agent repository.'); return 2; }
  from = path.resolve(from);
  try {
    if (check) {
      const result = compare({ from, root });
      const at = `copies taken from ${recordedCommit({ root }) || 'an unknown commit'}, t-agent is at ${headCommit(from)}`;
      if (!outOfDate(result)) { log(`The copies are in date (${at}).`); return 0; }
      for (const line of describe(result)) error(line);
      error(`The copies are out of date (${at}). Run npm run sync:t-agent.`);
      return 1;
    }
    const done = sync({ from, root });
    for (const file of done.written) log(`written: ${file}`);
    for (const file of done.removed) log(`removed: ${file}`);
    log(`${done.written.length} written, ${done.removed.length} removed; the commit line names ${done.commit}.`);
    if (done.vendorChanged) log('A vendor file changed: run npm run build:browser-ui and commit ui/dist/.');
    const left = describe({ differs: [], missing: [], added: [], gone: [], lost: done.lost, unvendored: done.unvendored });
    for (const line of left) error(line);
    return left.length ? 1 : 0;
  } catch (failure) {
    error(failure.message);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { COPIES, compare, describe, outOfDate, sync, main, headCommit, recordedCommit, localImports, ROOT };
