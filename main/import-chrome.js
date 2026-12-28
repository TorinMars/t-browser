'use strict';
// Item E.2: bookmarks and history from the Chrome of this computer. Pure functions (the shapes of Chrome's files) first, then the file access:
// Chrome's files are copied to a temporary folder and read there (Chrome holds a lock on the live ones). Passwords are never read: no `Login Data`,
// no Keychain (the person exports them from Chrome into Bitwarden). "Import from Chrome" in docs/design/browser-app-data.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BAR, OTHER } = require('./bookmarks');

const CHROME_EPOCH_MS = 11644473600000; // 1601-01-01 to 1970-01-01
const MAX_VISITS = 100000;
const MOBILE_TITLE = 'Mobile bookmarks';
// Signed in to a Google account, Chrome keeps the account's bookmarks in a second file of the same shape.
const BOOKMARK_FILES = ['Bookmarks', 'AccountBookmarks'];

// Chrome's times are microseconds since 1601; 0 when there is none.
function chromeTimeToMs(value) {
  const ms = Math.floor(Number(value) / 1000) - CHROME_EPOCH_MS;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

const safeProfileId = id => typeof id === 'string' && id.length > 0 && id.length <= 80 && !/[/\\\0]/.test(id) && id !== '.' && id !== '..';

// The profiles named in Chrome's `Local State`: [{ id (the folder), name }].
function parseProfiles(localState) {
  const cache = localState && localState.profile && localState.profile.info_cache;
  if (!cache || typeof cache !== 'object') return [];
  return Object.entries(cache)
    .filter(([id]) => safeProfileId(id))
    .map(([id, info]) => ({ id, name: String((info && info.name) || id).slice(0, 80) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// One node of Chrome's `Bookmarks` file as a node of bookmarks.importTree, or null.
function toNode(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 100) return null;
  if (node.type === 'folder') {
    return { kind: 'folder', title: String(node.name || ''), addedAt: chromeTimeToMs(node.date_added), children: (Array.isArray(node.children) ? node.children : []).map(child => toNode(child, depth + 1)).filter(Boolean) };
  }
  if (node.type !== 'url') return null;
  return { kind: 'bookmark', title: String(node.name || ''), url: String(node.url || ''), addedAt: chromeTimeToMs(node.date_added) };
}

// Chrome's `Bookmarks` JSON as { bar: [nodes], other: [nodes] }: its bar into our bar, "Other bookmarks" into ours, the phone's bookmarks as a
// folder of "Other bookmarks".
function parseBookmarks(data) {
  const roots = (data && data.roots) || {};
  const children = root => (toNode({ type: 'folder', ...root }) || { children: [] }).children;
  const bar = children(roots.bookmark_bar);
  const other = children(roots.other);
  const mobile = children(roots.synced);
  if (mobile.length) other.push({ kind: 'folder', title: MOBILE_TITLE, addedAt: 0, children: mobile });
  return { bar, other };
}

// The visits of a Chrome `History` database, newest first: [{ url, title, time }]. Visits inside frames are left out.
// The times are turned into milliseconds in SQL: Chrome's numbers are too large for a JavaScript number.
function readVisits(database, limit = MAX_VISITS) {
  return database.prepare(`SELECT u.url AS url, u.title AS title, v.visit_time / 1000 - ${CHROME_EPOCH_MS} AS time
    FROM visits v JOIN urls u ON u.id = v.url WHERE (v.transition & 255) NOT IN (3, 4) ORDER BY v.visit_time DESC LIMIT ?`).all(limit)
    .map(row => ({ url: String(row.url), title: String(row.title || ''), time: Number(row.time) }));
}

// ---- The files ----

// Chrome's folder. A test run of the app (its own profile folder) reads only the folder it names, never the person's Chrome.
function chromeDir({ env = process.env, homedir = os.homedir } = {}) {
  if (env.TAGENT_BROWSER_CHROME_DIR) return env.TAGENT_BROWSER_CHROME_DIR;
  if (env.TAGENT_BROWSER_USER_DATA) return path.join(env.TAGENT_BROWSER_USER_DATA, 'no-chrome');
  return path.join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
}

// createChromeImporter({ dir, bookmarks, history, fsImpl, tmp })
//   dir        Chrome's folder (chromeDir)
//   bookmarks  the store of bookmarks.js
//   history    the history of history.js
function createChromeImporter({ dir, bookmarks, history, fsImpl = fs, tmp = os.tmpdir() }) {
  const has = (profile, name) => fsImpl.existsSync(path.join(dir, profile, name));

  function profiles() {
    let listed = [];
    try { listed = parseProfiles(JSON.parse(fsImpl.readFileSync(path.join(dir, 'Local State'), 'utf8'))); } catch { /* no Chrome, or no list */ }
    if (!listed.length) listed = [{ id: 'Default', name: 'Default' }];
    return listed.filter(profile => [...BOOKMARK_FILES, 'History'].some(name => has(profile.id, name)));
  }

  // Copies the files into a new folder of ours, runs `read(folder)`, and removes the folder.
  function withCopy(profile, names, read) {
    const folder = fsImpl.mkdtempSync(path.join(tmp, 'tagent-chrome-import-'));
    try {
      for (const name of names) if (has(profile, name)) fsImpl.copyFileSync(path.join(dir, profile, name), path.join(folder, name));
      return read(folder);
    } finally { fsImpl.rmSync(folder, { recursive: true, force: true }); }
  }

  // Both files in one tree each for the bar and "Other bookmarks", so the merge keeps an address once per folder. `unread`: a file that exists
  // could not be read; it throws when nothing was found in the others.
  function importBookmarks(profile) {
    const trees = { bar: [], other: [] };
    let unread = false;
    for (const name of BOOKMARK_FILES.filter(file => has(profile, file))) {
      try {
        const found = withCopy(profile, [name], folder => parseBookmarks(JSON.parse(fsImpl.readFileSync(path.join(folder, name), 'utf8'))));
        trees.bar = trees.bar.concat(found.bar);
        trees.other = trees.other.concat(found.other);
      } catch { unread = true; }
    }
    if (unread && !trees.bar.length && !trees.other.length) throw new Error('unreadable');
    const bar = bookmarks.importTree(BAR, trees.bar);
    const other = bookmarks.importTree(OTHER, trees.other);
    return { summary: Object.fromEntries(Object.keys(bar).map(key => [key, bar[key] + other[key]])), unread };
  }

  function importHistory(profile) {
    const visits = withCopy(profile, ['History', 'History-wal', 'History-journal'], folder => {
      const { DatabaseSync } = require('node:sqlite');
      const database = new DatabaseSync(path.join(folder, 'History'));
      try { return readVisits(database); } finally { database.close(); }
    });
    const summary = history.importVisits(visits);
    if (summary.failed) throw new Error('The history could not be saved');
    return summary;
  }

  // { profile, bookmarks: boolean, history: boolean } -> { bookmarks?, history?, errors: ['bookmarks' | 'bookmarksPart' | 'history' | 'profile'] }
  // A part whose file does not exist is not an error: its counts are zero.
  function run({ profile, bookmarks: wantBookmarks, history: wantHistory } = {}) {
    const out = { errors: [] };
    if (!safeProfileId(profile) || !profiles().some(item => item.id === profile)) return { errors: ['profile'] };
    const part = (name, work) => {
      try { work(); } catch { out.errors.push(name); }
    };
    if (wantBookmarks) part('bookmarks', () => {
      const { summary, unread } = importBookmarks(profile);
      out.bookmarks = summary;
      if (unread) out.errors.push('bookmarksPart');
    });
    if (wantHistory) part('history', () => { out.history = has(profile, 'History') ? importHistory(profile) : { added: 0, duplicates: 0, unsupported: 0 }; });
    return out;
  }

  return { profiles, run };
}

module.exports = { chromeTimeToMs, parseProfiles, parseBookmarks, readVisits, chromeDir, createChromeImporter, MAX_VISITS, MOBILE_TITLE };
