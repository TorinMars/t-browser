'use strict';
// The one session of the private windows ("Private windows" in docs/design/browser-app-private.md). It lives in memory (no `persist:` prefix,
// no cache), is made when the first private window opens, and everything in it is removed when the last one has closed. The modules that
// install something on a session register here (onSetup), and the ones that keep a note about a private visit register its end (onEnd).
// No Electron import: what it needs is handed in, so test/browser-app-private.test.js runs it with fakes.

const PARTITION = 'tagent-private';
const STEP_MS = 5000; // one step of the clean-up may not hold the next private window for longer
const GONE_MS = 3000; // how long the clean-up waits for the pages of the closed windows to be destroyed
const MAX_ICON = 512 * 1024;

const within = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timed out')), ms);
  if (timer.unref) timer.unref();
  Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

// createPrivateSession({ fromPartition, allContents, app, log })
//   fromPartition  (name, options) => a session (session.fromPartition of Electron)
//   allContents    () => every web contents of the app (webContents.getAllWebContents)
//   app            optional: every web contents of the private session is marked as it is made
function createPrivateSession({ fromPartition, allContents = () => [], app = null, log = console, stepMs = STEP_MS, goneMs = GONE_MS }) {
  let session = null;
  let windows = 0;
  let ending = null; // the clean-up under way
  const setups = [];
  const ends = [];
  const busyChecks = [];
  const marked = new WeakSet(); // the web contents of private windows: their tabs, their popups and the windows' own pages

  const sessionOf = contents => { try { return contents.session; } catch { return null; } };
  const own = contents => Boolean(session && contents && sessionOf(contents) === session);
  const busy = () => busyChecks.some(check => check());
  const safely = (what, run) => { try { return run(); } catch (error) { log.warn(`Private session: ${what}: ${error && error.message}`); return undefined; } };

  if (app) app.on('web-contents-created', (_event, contents) => { if (own(contents)) marked.add(contents); });

  function make() {
    const made = fromPartition(PARTITION, { cache: false });
    // Refused until a module says otherwise.
    made.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    made.setPermissionCheckHandler(() => false);
    made.setDevicePermissionHandler(() => false);
    session = made;
    for (const setup of setups) safely('setup', () => setup(made));
  }

  // The pages of the closed windows go first, so that nothing they do on the way out is written after the data was removed.
  function destroyed(leftovers) {
    const waits = leftovers.map(contents => new Promise(resolve => {
      if (contents.isDestroyed()) { resolve(); return; }
      contents.once('destroyed', resolve);
      safely('closing a page', () => contents.close());
    }));
    return within(Promise.all(waits), goneMs).catch(error => log.warn(`Private session: a page did not close: ${error.message}`));
  }

  async function clean(leftovers) {
    if (leftovers.length) await destroyed(leftovers);
    const steps = [
      ['clearData', () => session.clearData?.()],
      ['clearStorageData', () => session.clearStorageData()],
      ['clearCache', () => session.clearCache()],
      ['clearCodeCaches', () => session.clearCodeCaches?.({})],
      ['clearSharedDictionaryCache', () => session.clearSharedDictionaryCache?.()],
      ['clearAuthCache', () => session.clearAuthCache()],
      ['clearHostResolverCache', () => session.clearHostResolverCache()],
      // A download that still runs keeps its connection; settled() closes them when it ends.
      ['closeAllConnections', () => (busy() ? undefined : session.closeAllConnections())],
    ];
    for (const [name, run] of steps) {
      try { await within(run(), stepMs); } catch (error) { log.warn(`Private session: ${name}: ${error && error.message}`); }
    }
  }

  // The last private window has closed. The app's own notes are dropped at once; the session's data right after.
  function end() {
    for (const drop of ends) safely('ending', drop);
    const leftovers = allContents().filter(own);
    const run = (ending || Promise.resolve()).then(() => clean(leftovers)).catch(error => log.warn(`Private session: ${error && error.message}`))
      .finally(() => { if (ending === run) ending = null; });
    ending = run;
  }

  return {
    // A private window opens: the session, made now when this is the first one.
    acquire() {
      if (!session) make();
      windows += 1;
      return session;
    },
    // A private window has closed and its tabs are gone.
    release() {
      if (!windows) return;
      windows -= 1;
      if (!windows) end();
    },
    // Resolves when a clean-up under way is over: a new window loads nothing before that.
    ready: () => ending || Promise.resolve(),
    count: () => windows,
    current: () => session,
    owns: own,
    mark: contents => { marked.add(contents); },
    has: contents => Boolean(contents) && (marked.has(contents) || own(contents)),
    onSetup(setup) { setups.push(setup); if (session) safely('setup', () => setup(session)); },
    onEnd(drop) { ends.push(drop); },
    keepConnectionsWhile(check) { busyChecks.push(check); },
    settled() { if (session && !windows && !busy()) safely('closing connections', () => { Promise.resolve(session.closeAllConnections()).catch(() => {}); }); },
  };
}

// The picture of a tab's icon as a data: address, fetched with the private session, so the window's own page (which uses the app's default
// session, with a cache on disk) never asks for it. Null for anything that is not a picture of a web page.
function createIconFetcher({ current, maxBytes = MAX_ICON, timeoutMs = 5000 }) {
  return async function iconData(url) {
    const address = String(url || '');
    if (/^data:image\//i.test(address)) return address.length <= maxBytes * 2 ? address : null;
    const session = current();
    if (!session || !/^https?:\/\//i.test(address)) return null;
    try {
      const response = await session.fetch(address, { credentials: 'include', signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) return null;
      const header = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const type = !header || header === 'application/octet-stream' ? 'image/x-icon' : header;
      if (!/^image\/[\w.+-]+$/.test(type)) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length && bytes.length <= maxBytes ? `data:${type};base64,${bytes.toString('base64')}` : null;
    } catch { return null; }
  };
}

module.exports = { PARTITION, createPrivateSession, createIconFetcher };
