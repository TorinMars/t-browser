'use strict';
// Item E.2: keeps the app's bookmarks and the engine's copy the same, with the pairing token; the engine shares its copy with the person's other
// engines (services/browser-bookmarks.js). The set is compared in buckets (bookmarks.js): only the buckets that differ are sent and answered. An
// engine without that (it answers 405 to GET) gets every record, in requests of a bounded size, and keeps what it has room for.
// It runs shortly after a change here and every two minutes for changes made elsewhere.
// "Bookmark sync" in docs/design/browser-app-data.md. Everything outside is injected; no Electron import.
const pairing = require('./pairing');
const { parentsFirst } = require('./bookmarks');

const SYNC_PATH = '/api/browser-ext/bookmarks';
const INTERVAL_MS = 2 * 60_000;
const DEBOUNCE_MS = 3_000;
const TIMEOUT_MS = 30_000;
const PART_BYTES = 4 * 1024 * 1024; // the records of one request
const PART_BUCKETS = 16; // the buckets of one request, which bounds the answer

// `records` in runs of at most PART_BYTES of JSON (one record at least).
function parts(records, limit = PART_BYTES) {
  const out = [];
  let part = [];
  let bytes = 0;
  for (const record of records) {
    const size = Buffer.byteLength(JSON.stringify(record)) + 1;
    if (part.length && bytes + size > limit) { out.push(part); part = []; bytes = 0; }
    part.push(record);
    bytes += size;
  }
  if (part.length) out.push(part);
  return out;
}

function createBookmarkSync({ store, tokenStore, dataHome, fs, fetchImpl = (...args) => fetch(...args), timers = globalThis, log = message => console.log(message), intervalMs = INTERVAL_MS, debounceMs = DEBOUNCE_MS }) {
  let running = null;
  let again = false;
  let debounce = null;
  let interval = null;
  let stopped = true;
  let lastSkipped = 0;
  let saidFull = false;

  // The records of the answers are merged in one step, after every request: merge() must see a folder together with what it holds.
  async function exchange(call) {
    const probe = await call(SYNC_PATH);
    if (probe.status === 405) return { old: true, ...await sendAll(call) };
    if (!probe.ok) return null;
    const theirs = await probe.json();
    if (!theirs || !Array.isArray(theirs.digests)) return false;
    const mine = store.digests();
    const differing = mine.map((digest, i) => i).filter(i => mine[i] !== (theirs.digests[i] || ''));
    if (!differing.length) return { old: false, records: [], skipped: lastSkipped };
    const records = [];
    let skipped = 0;
    const send = async body => {
      const response = await call(`${SYNC_PATH}/chunks`, body);
      if (!response.ok) throw new Error('refused');
      const answer = await response.json();
      if (!answer || !Array.isArray(answer.records)) throw new Error('bad answer');
      for (const record of answer.records) records.push(record);
      skipped += Number(answer.skipped) || 0;
    };
    // The folders first, so that the engine never holds a record without its folder while the rest is on its way.
    const folders = parentsFirst(store.recordsInBuckets(differing), store.recordById).filter(record => record.kind === 'folder');
    for (const part of parts(folders)) await send({ buckets: [], records: part });
    for (let at = 0; at < differing.length; at += PART_BUCKETS) {
      const buckets = differing.slice(at, at + PART_BUCKETS);
      const sent = parts(store.recordsInBuckets(buckets));
      for (const part of sent.slice(0, -1)) await send({ buckets: [], records: part });
      await send({ buckets, records: sent.length ? sent[sent.length - 1] : [] });
    }
    return { old: false, records, skipped };
  }

  async function sendAll(call) {
    const records = [];
    let skipped = 0;
    const all = parts(parentsFirst(store.exportRecords(), store.recordById));
    for (const part of all.length ? all : [[]]) {
      const response = await call(SYNC_PATH, { records: part });
      if (!response.ok) throw new Error('refused');
      const answer = await response.json();
      if (!answer || !Array.isArray(answer.records)) throw new Error('bad answer');
      for (const record of answer.records) records.push(record);
      skipped += Number(answer.skipped) || 0;
    }
    return { records, skipped };
  }

  // One round: 'ok', 'off' (not paired, no engine, or an engine without this route) or 'failed'. Never rejects.
  async function round() {
    const paired = tokenStore.load();
    const engineUrl = paired ? pairing.readServerUrl({ fs, dataHome: dataHome() }) : null;
    if (!engineUrl) return 'off';
    const call = (path, body) => fetchImpl(`${engineUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${paired.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    try {
      const out = await exchange(call);
      if (out === null) return 'off';
      if (!out) return 'failed';
      store.merge(out.records);
      if (out.skipped && out.skipped !== lastSkipped) log(`Bookmark sync: ${out.skipped} bookmarks do not fit in T-Agent and stay on this computer`);
      lastSkipped = out.skipped;
      store.setSyncInfo({ notSynced: out.skipped, oldEngine: out.old });
      const { full, limit } = store.status();
      if (full && !saidFull) log(`Bookmarks: the limit of ${limit} is reached; no new bookmark is added`);
      saidFull = full;
      return 'ok';
    } catch { return 'failed'; }
  }

  // One round at a time; a request during a round runs one more after it.
  function sync() {
    if (running) { again = true; return running; }
    running = (async () => {
      let result;
      do { again = false; result = await round(); } while (again && !stopped);
      return result;
    })().finally(() => { running = null; });
    return running;
  }

  function changed() {
    if (stopped) return;
    timers.clearTimeout(debounce);
    debounce = timers.setTimeout(() => { void sync(); }, debounceMs);
    if (debounce && debounce.unref) debounce.unref();
  }
  function start() {
    if (!stopped) return;
    stopped = false;
    interval = timers.setInterval(() => { void sync(); }, intervalMs);
    if (interval && interval.unref) interval.unref();
    changed();
  }
  function stop() {
    stopped = true;
    timers.clearTimeout(debounce);
    timers.clearInterval(interval);
  }

  return { sync, changed, start, stop };
}

module.exports = { createBookmarkSync, parts, SYNC_PATH };
