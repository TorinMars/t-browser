'use strict';
// The site icons the browser keeps: one per site (host) in a SQLite file `site-icons.sqlite` of the userData folder, and the function that decides
// whether a page's icon is fetched and what of the answer is kept. The browser's own pages load no image from the network, so they get the icon as a
// data: address from here. No Electron import here. "Site icons" in docs/design/browser-app-data.md.
const crypto = require('node:crypto');
const path = require('node:path');
const { recordable, hostKey } = require('./history');

const FILE_NAME = 'site-icons.sqlite';
const MAX_ICON = 100 * 1024;
const MAX_HOSTS = 3000;
const FRESH_MS = 7 * 24 * 60 * 60 * 1000; // an icon with the same address is not fetched again before this
const RETRY_MS = 10 * 60 * 1000; // a host is asked at most once in this time, also after a failure
const TIMEOUT_MS = 10000;
const MAX_TRIES = 5000; // hosts whose last try is remembered

const dataUrl = icon => `data:${icon.mime};base64,${icon.data.toString('base64')}`;

function openDatabase(file) {
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(file);
}

// createSiteIcons({ file, now, open, maxHosts, onChange })
//   file      the database file, or ':memory:'
// A file that cannot be opened turns the feature off: every method answers empty and nothing throws.
function createSiteIcons({ file, now = Date.now, open = openDatabase, maxHosts = MAX_HOSTS, onChange = () => {} }) {
  let db = null;
  try {
    db = open(file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS icons (
        host TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        data BLOB NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        updated INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS icons_updated ON icons(updated);
    `);
  } catch (error) {
    try { if (db) db.close(); } catch { /* already closed */ }
    db = null;
    console.error('Site icons are off:', error && error.message);
  }
  const ready = () => db !== null;
  const stmt = {};
  const prepare = (name, sql) => (stmt[name] ||= db.prepare(sql));
  let generation = 0; // counts the clean-ups: an answer that was on its way during one is not written

  function get(host) {
    if (!ready() || typeof host !== 'string' || !host) return null;
    try {
      const row = prepare('get', 'SELECT mime, data, source, updated FROM icons WHERE host = ?').get(host);
      return row ? { mime: row.mime, data: Buffer.from(row.data), source: row.source, updated: Number(row.updated) } : null;
    } catch { return null; }
  }

  // { [host]: icon } for the hosts that have one.
  function getMany(hosts) {
    const found = [];
    for (const host of Array.isArray(hosts) ? hosts : []) {
      const icon = get(host);
      if (icon) found.push([host, icon]);
    }
    return Object.fromEntries(found);
  }

  // The data: address of the icon of a page's site, or null.
  function forUrl(pageUrl) {
    const icon = get(hostKey(pageUrl));
    return icon ? dataUrl(icon) : null;
  }

  function put(host, { mime, data, source = '' } = {}) {
    if (!ready() || typeof host !== 'string' || !host || !mime || !data?.length || data.length > MAX_ICON) return false;
    try {
      prepare('put', `INSERT INTO icons (host, mime, data, source, updated) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(host) DO UPDATE SET mime = excluded.mime, data = excluded.data, source = excluded.source, updated = excluded.updated`)
        .run(host, String(mime), data, String(source), now());
      // Over the limit, the hosts updated longest ago go.
      prepare('trim', 'DELETE FROM icons WHERE host IN (SELECT host FROM icons ORDER BY updated DESC, rowid DESC LIMIT -1 OFFSET ?)').run(maxHosts);
      onChange();
      return true;
    } catch { return false; }
  }

  function remove(hosts) {
    if (!ready() || !Array.isArray(hosts)) return 0;
    let removed = 0;
    try {
      for (const host of hosts) removed += Number(prepare('remove', 'DELETE FROM icons WHERE host = ?').run(String(host)).changes);
    } catch { /* what could be removed is removed */ }
    if (removed) onChange();
    return removed;
  }

  // After a removal from the history or of a bookmark: every icon whose host is not in `hosts` goes. Returns how many went.
  function keepOnly(hosts) {
    if (!ready()) return 0;
    generation += 1;
    const keep = new Set(hosts);
    try {
      return remove(db.prepare('SELECT host FROM icons').all().map(row => row.host).filter(host => !keep.has(host)));
    } catch { return 0; }
  }

  function close() {
    if (!db) return;
    try { db.close(); } catch { /* already closed */ }
    db = null;
  }

  return { ready, get, getMany, forUrl, put, remove, keepOnly, generation: () => generation, close };
}

// What an icon is, decided from its bytes. SVG has no first bytes of its own: it counts only when the server says it and the text holds `<svg`.
function iconType(bytes, header = '') {
  const starts = (...values) => values.every((value, at) => value === null || bytes[at] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (starts(0x00, 0x00, 0x01, 0x00)) return 'image/x-icon';
  if (starts(0x42, 0x4d)) return 'image/bmp';
  const said = String(header).split(';')[0].trim().toLowerCase();
  return said === 'image/svg+xml' && bytes.toString('utf8').includes('<svg') ? 'image/svg+xml' : null;
}

// A data: address of the page's own list: { bytes, header }, or null.
function decodeData(address) {
  const match = /^data:([^,]*),([\s\S]*)$/i.exec(address);
  if (!match || match[2].length > MAX_ICON * 3) return null;
  try {
    const bytes = /;\s*base64\s*$/i.test(match[1]) ? Buffer.from(match[2], 'base64') : Buffer.from(decodeURIComponent(match[2]), 'utf8');
    return { bytes, header: match[1] };
  } catch { return null; }
}

// The body of an answer, at most MAX_ICON bytes; null as soon as it is larger (nothing more is read).
async function readLimited(response) {
  if (Number(response.headers.get('content-length')) > MAX_ICON) { await response.body?.cancel().catch(() => {}); return null; }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > MAX_ICON) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(Buffer.from(value));
  }
}

// createIconCollector({ store, fetch, now, visited }) -> collect(pageUrl, favicons): what the browser does with the icons a page names. The caller decides
// which pages count (data-host.js); here are the rules of the address, the times, the size and the kind. Resolves to whether an icon was written.
//   fetch   (address, options) => Response, with the profile's session
//   visited (host) => whether the history holds the host: without an entry nothing is fetched or written
function createIconCollector({ store, fetch, now = Date.now, timeoutMs = TIMEOUT_MS, visited = () => true }) {
  const tried = new Map(); // host -> when it was asked last
  let seen = store.generation();

  async function download(address) {
    const response = await fetch(address, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200) { await response.body?.cancel().catch(() => {}); return null; }
    const bytes = await readLimited(response);
    return bytes && { bytes, header: response.headers.get('content-type') || '' };
  }

  return async function collect(pageUrl, favicons) {
    if (!store.ready() || !recordable(pageUrl)) return false;
    const host = hostKey(pageUrl);
    const address = (Array.isArray(favicons) ? favicons : []).find(entry => typeof entry === 'string' && /^(https?|data):/i.test(entry));
    if (!host || !address) return false;
    const inline = /^data:/i.test(address);
    // An address written into the page can be long: its digest names it.
    const source = inline ? `data:${crypto.createHash('sha256').update(address).digest('hex')}` : address;
    const stored = store.get(host);
    if (stored && stored.source === source && now() - stored.updated < FRESH_MS) return false;
    const generation = store.generation();
    if (generation !== seen) { seen = generation; tried.clear(); }
    if (!inline && tried.has(host) && now() - tried.get(host) < RETRY_MS) return false;
    // Asked last: this runs on every page load, and this check reads more than those above.
    if (!visited(host)) return false;
    if (!inline) {
      tried.delete(host);
      tried.set(host, now());
      if (tried.size > MAX_TRIES) tried.delete(tried.keys().next().value);
    }
    let found = null;
    try { found = inline ? decodeData(address) : await download(address); } catch { return false; }
    if (!found || !found.bytes.length || found.bytes.length > MAX_ICON || store.generation() !== generation || !visited(host)) return false;
    const mime = iconType(found.bytes, found.header);
    return mime ? store.put(host, { mime, data: found.bytes, source }) : false;
  };
}

const siteIconsFile = userData => path.join(userData, FILE_NAME);

module.exports = { createSiteIcons, createIconCollector, iconType, hostKey, dataUrl, siteIconsFile, FILE_NAME, MAX_ICON, MAX_HOSTS, FRESH_MS, RETRY_MS };
