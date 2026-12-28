'use strict';
// Item 2.2: the Electron part of the bridge. It puts together the bridge client (bridge.js), the commands (bridge-commands.js), the tabs of this
// app (the host the commands are written against), the agent-control indicator and the small pairing window.
// Two layers: createTabHost() adapts the windows of window.js to the host of bridge-commands.js (tested with real windows in
// test/browser-app-bridge-electron.test.js), and createBridgeHost() is the wiring. "Built: the bridge client (item 2.2)" in
// docs/design/browser-app-engine-connection.md.
const fs = require('node:fs');
const path = require('node:path');
const { call } = require('./bridge-page');
const { createCdpHost } = require('./cdp-tabs');
const { createBridge } = require('./bridge');
const { createBookmarkSync } = require('./bookmark-sync'); // item E.2
const { createCommands, loadShared, METHODS, WIRE_FEATURES } = require('./bridge-commands');
const { createTokenStore, resolveDataHome, readDataHomePreference, PairingError } = require('./pairing');
const { createGateScreens, createInputMarks } = require('./overlay'); // item 2.5
const { createAttention } = require('./attention'); // the quiet browser
const cdp = require('./cdp-session');
const { isFileUrl } = require('./local-files');

const SCRIPT_WORLD = 997; // the isolated world of the bridge's page scripts (the extension host uses others)
const LOAD_WAIT_MS = 15_000;
const INDICATOR_LINGER_MS = 6_000; // the tab stays marked this long after the agent's last command
const TOAST_MS = 2_400;
const FIRST_FRAME_MS = 80; // after an attach the page needs a moment to draw its first frame
const CHANNELS = Object.freeze({ state: 'bridge:state', pair: 'bridge:pair', unpair: 'bridge:unpair', event: 'bridge:event' });

// The keys of sendInputEvent that differ from the wire's key names.
const KEY_NAMES = Object.freeze({ ' ': 'Space', Space: 'Space', Spacebar: 'Space', Esc: 'Escape', Del: 'Delete', Return: 'Enter', Left: 'Left', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' });
const MODIFIER_NAMES = Object.freeze({ Control: 'control', Meta: 'meta', Shift: 'shift', Alt: 'alt' });
const BUTTONS = new Set(['left', 'right', 'middle']);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Whether agent sessions may see a tab and act on it. A tab in which the person has opened a local file (taLocal, main/tabs.js) is the person's
// alone until it closes, also while it shows a web page: the file is still in its back and forward list. So is any tab that shows a local file.
// For a session such a tab does not exist.
const sessionMaySee = (shell, tab) => {
  const contents = shell.tabs.contentsFor?.(tab.id);
  return contents?.taLocal !== true && !isFileUrl(tab.url) && !isFileUrl(contents?.getURL?.());
};

// The host of bridge-commands.js over the windows of window.js. `browser` is the window manager (createBrowser). The tabs a session opens live in
// its background shell; nothing here changes the person's window, tab or focus. `attention` (attention.js) is who may bring a tab to the person,
// and `owns(id)` says whether a session has a tab.
function createTabHost({ browser, wait: pause = wait, showNative = true, marks = createInputMarks(), attention = null, owns = () => false }) {
  // Every shell a session's tab can be in; a test's browser may have no background.
  const shells = () => (browser.tabShells || browser.allShells)();
  // The window that has the tab, whoever may see it; shellOf is the one for sessions.
  const windowOf = id => shells().find(shell => shell.tabs.has(id)) || null;
  const shellOf = id => {
    const shell = windowOf(id);
    const tab = shell?.tabs.list().tabs.find(item => item.id === id);
    return tab && sessionMaySee(shell, tab) ? shell : null;
  };
  // "Active" is what the person sees: never true in the background.
  const describe = (shell, tab, activeId) => ({ id: tab.id, windowId: shell.id, url: tab.url, title: tab.title, active: !shell.background && tab.id === activeId });
  const contentsOf = id => { const shell = shellOf(id); return shell ? shell.tabs.contentsFor(id) : null; };
  const need = id => { const contents = contentsOf(id); if (!contents) throw Object.assign(new Error('There is no such tab'), { code: 'TAB_NOT_FOUND' }); return contents; };

  // Resolves when the tab's page stopped loading (or after the wait); never rejects.
  function loaded(contents, ms = LOAD_WAIT_MS) {
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(timer); contents.removeListener('did-stop-loading', finish); contents.removeListener('destroyed', finish); resolve(); };
      const timer = setTimeout(finish, ms);
      contents.once('did-stop-loading', finish);
      contents.once('destroyed', finish);
      if (!contents.isLoading()) setTimeout(finish, 50);
    });
  }
  // Input and pictures need a page that draws and takes the focus: focus emulation on the debugger (cdp-session.js) gives it that wherever the
  // tab is, so no tab is ever brought to the front for a session's work.
  async function show(id) {
    const contents = contentsOf(id);
    if (!contents) return;
    try { if (await cdp.live(contents)) await pause(FIRST_FRAME_MS); } catch { /* another debugger (DevTools): the command says what fails */ }
  }

  // The agent's input events (the gate's guard on a covered tab lets them through: marks).
  function sendMouse(contents, event) {
    const zoom = contents.getZoomFactor ? contents.getZoomFactor() : 1;
    const x = Math.round(event.x * zoom);
    const y = Math.round(event.y * zoom);
    const modifiers = (event.modifiers || []).map(name => MODIFIER_NAMES[name]).filter(Boolean);
    if (event.type === 'move') { contents.sendInputEvent({ type: 'mouseMove', x, y, modifiers }); return; }
    if (event.type === 'wheel') { contents.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: -event.dx, deltaY: -event.dy, modifiers }); return; }
    const button = BUTTONS.has(event.button) ? event.button : 'left';
    contents.sendInputEvent({ type: 'mouseMove', x, y, modifiers });
    for (let n = 1; n <= (event.count || 1); n += 1) {
      contents.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: n, modifiers });
      contents.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: n, modifiers });
    }
  }
  async function sendKeys(contents, { text, key, modifiers = [] }) {
    if (typeof text === 'string') { await contents.insertText(text); return; }
    const names = modifiers.map(name => MODIFIER_NAMES[name]).filter(Boolean);
    const keyCode = KEY_NAMES[key] || key;
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: names });
    if (key.length === 1 && !names.includes('control') && !names.includes('meta')) contents.sendInputEvent({ type: 'char', keyCode: key, modifiers: names });
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: names });
  }

  const opening = new Set(); // tabs a session is opening and does not own yet: they count as held (site-host.js)
  const host = {
    opening,
    tabs() {
      const out = [];
      for (const shell of shells()) { const { tabs, activeId } = shell.tabs.list(); for (const tab of tabs) if (sessionMaySee(shell, tab)) out.push(describe(shell, tab, activeId)); }
      return out;
    },
    tab(id) {
      const shell = shellOf(id);
      if (!shell) return null;
      const { tabs, activeId } = shell.tabs.list();
      const tab = tabs.find(item => item.id === id);
      return tab ? describe(shell, tab, activeId) : null;
    },
    contents: id => need(id),
    // A tab that exists in a window and is the person's alone (the session panel says why, gate-control.js).
    personOnly: id => Boolean(windowOf(id)) && !shellOf(id),
    tabIdOf(contents) {
      for (const shell of shells()) { const tab = shell.tabs.tabOf(contents); if (tab) return tab.id; }
      return null;
    },
    // A session's tab always opens in the background, also one that is to be shown to the person (`active`, a recording's `window: 'front'`):
    // that is a request for them, made once the session has the tab (forPerson).
    async open(url) {
      const shell = browser.backgroundShell();
      const tab = shell.tabs.create(url, { activate: false });
      if (!tab) throw Object.assign(new Error('This address cannot be opened in a tab'), { code: 'TAB_NOT_SCRIPTABLE' });
      opening.add(tab.id); // the caller adopts it right after this returns
      const release = () => setTimeout(() => opening.delete(tab.id), 0);
      const contents = shell.tabs.contentsFor(tab.id);
      // A blank tab has no document until it loads one; a recording needs it before the page loads.
      if (contents && url === 'about:blank') await contents.loadURL('about:blank').catch(() => {});
      // Attached at once: a box of the page during its load is held for the session and does not appear in front of the person.
      if (contents) Promise.resolve(host.watch?.(tab.id)).catch(() => {});
      if (contents) await loaded(contents);
      release();
      return host.tab(tab.id) || { id: tab.id, windowId: shell.id, url, title: '', active: false };
    },
    forPerson(id) { attention?.request(id); },
    close: id => { const shell = shellOf(id); return Boolean(shell) && shell.tabs.close(id); },
    // A session that asks to show a tab asks for the person: the tab comes to them when they click.
    activate: id => { if (!shellOf(id)) return false; attention?.request(id); return true; },
    async navigate(id, { url, action, wait: waitFor }) {
      const shell = shellOf(id);
      const contents = need(id);
      if (action === 'go') { if (!shell.tabs.navigate(id, url)) throw Object.assign(new Error('This address cannot be opened in a tab'), { code: 'TAB_NOT_SCRIPTABLE' }); }
      else if (action === 'back' || action === 'forward') {
        // The step may not land on a local file the person had opened in this tab.
        const history = contents.navigationHistory;
        const entry = history?.getAllEntries?.()[history.getActiveIndex() + (action === 'back' ? -1 : 1)];
        if (isFileUrl(entry?.url)) throw Object.assign(new Error('This address cannot be opened in a tab'), { code: 'TAB_NOT_SCRIPTABLE' });
        shell.tabs[action](id);
      }
      else shell.tabs.reload(id);
      if (waitFor !== 'none') { await pause(20); await loaded(contents); }
      return host.tab(id);
    },
    async page(id, name, args) {
      const contents = need(id);
      const answer = await contents.executeJavaScriptInIsolatedWorld(SCRIPT_WORLD, [{ code: call(name, args) }]);
      return answer === undefined ? null : answer;
    },
    async evaluate(id, expression, { awaitPromise = true } = {}) {
      const contents = need(id);
      const code = `(async () => { try { let v = (0, eval)(${JSON.stringify(expression)}); if (${awaitPromise ? 'true' : 'false'}) v = await v; return { ok: true, value: JSON.parse(JSON.stringify(v) ?? 'null'), type: v === null ? 'null' : typeof v }; } catch (error) { return { ok: false, error: String(error && error.message || error) }; } })()`;
      const answer = await contents.executeJavaScript(code);
      if (!answer || !answer.ok) throw new Error(answer && answer.error ? answer.error : 'Evaluation failed');
      return { value: answer.value, type: answer.type };
    },
    async screenshot(id) {
      const contents = need(id);
      await show(id);
      const image = await contents.capturePage();
      const size = image.getSize();
      return { data_base64: image.toPNG().toString('base64'), width: size.width, height: size.height, format: 'png' };
    },
    async mouse(id, event) {
      const contents = need(id);
      await show(id);
      await marks.during(contents, () => sendMouse(contents, event));
    },
    async keys(id, input) {
      const contents = need(id);
      await show(id);
      await marks.during(contents, () => sendKeys(contents, input));
    },
    reveal(origin) {
      const found = host.tabs().filter(tab => { try { return new URL(tab.url).origin === origin; } catch { return false; } });
      if (!found.length) return { focused: false };
      const inBackground = tab => Boolean(shellOf(tab.id)?.background);
      const chosen = found.find(tab => tab.active) || found.filter(tab => !inBackground(tab)).pop() || found[found.length - 1];
      const shell = shellOf(chosen.id);
      if (!shell) return { focused: false };
      // A session's background tab: the person is asked. A tab in their window is shown, as they asked for it.
      if (shell.background) { if (owns(chosen.id)) attention?.request(chosen.id); return { focused: false, tab_id: chosen.id }; }
      shell.tabs.activate(chosen.id);
      if (!shell.win.isDestroyed()) shell.win.show();
      return { focused: true, tab_id: chosen.id };
    },
  };
  // The debugger is also detached from a tab that sessions no longer see (hide() of bridge-commands.js).
  const find = id => windowOf(id)?.tabs.contentsFor(id) || null;
  Object.assign(host, createCdpHost({ need, find, show, showNative, shows: contents => !shells().some(shell => shell.background && shell.tabs.ownsContents(contents)) }));
  const sendCdp = host.send;
  host.send = (id, method, params, options) => (String(method).startsWith('Input.') ? marks.during(need(id), () => sendCdp(id, method, params, options)) : sendCdp(id, method, params, options));
  return host;
}

// createBridgeHost({ electron, browser, userData, headless, env })
//   Returns { start, stop, state, openPairing, menuHandlers }. The bridge stays off in a test run (TAGENT_BROWSER_USER_DATA is set, or --self-test)
//   unless TAGENT_BROWSER_BRIDGE=1, so a test never reads the pairing file of the person's own T-Agent.
function createBridgeHost({ electron, browser, userData, headless = false, env = process.env, version = null, execFile = null, session = null, bookmarks = null }) {
  const { app, BrowserWindow, ipcMain } = electron;
  const enabled = env.TAGENT_BROWSER_BRIDGE === '1' || (env.TAGENT_BROWSER_BRIDGE !== '0' && !env.TAGENT_BROWSER_USER_DATA && !process.argv.includes('--self-test'));
  let preference = null;
  if (enabled && process.platform === 'darwin') {
    const run = execFile || ((file, args) => require('node:child_process').execFileSync(file, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }));
    preference = readDataHomePreference(run);
  }
  const dataHome = () => resolveDataHome({ env, preference });
  const marks = createInputMarks();
  // The quiet browser: the notices and the Dock, and the short line over the page. A test run shows none and reads `notices`.
  const notices = []; // { title, body, click }, the last 20
  const shownNotices = new Set();
  const notify = notice => {
    notices.push(notice);
    if (notices.length > 20) notices.shift();
    const { Notification } = electron;
    if (headless || !Notification?.isSupported?.()) return;
    const made = new Notification({ title: notice.title, body: notice.body });
    const done = () => shownNotices.delete(made);
    made.on('click', () => { done(); app.focus?.({ steal: true }); notice.click(); });
    made.on('close', done);
    shownNotices.add(made);
    made.show();
  };
  const toast = (shell, text) => {
    const { WebContentsView } = electron;
    if (!WebContentsView || shell.win.isDestroyed()) return;
    const view = new WebContentsView({ webPreferences: { sandbox: true, javascript: false, transparent: true } });
    view.setBackgroundColor('#00000000');
    const safe = String(text).replace(/[&<>"]/g, mark => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[mark]);
    const page = `<!doctype html><meta charset="utf-8"><body style="margin:0;display:flex;justify-content:center;align-items:center;height:100vh;overflow:hidden;font:14px system-ui;background:transparent"><div style="height:44px;display:flex;align-items:center;padding:0 20px;border-radius:22px;background:#2c2c2e;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:calc(100% - 16px)">${safe}</div>`;
    view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`).catch(() => {});
    const { width, height } = shell.win.contentView.getBounds();
    const wide = Math.min(520, width);
    view.setBounds({ x: Math.round((width - wide) / 2), y: Math.max(0, height - 76), width: wide, height: 60 });
    shell.tabs.setToastView(view);
    const timer = setTimeout(() => {
      if (!shell.win.isDestroyed()) shell.tabs.setToastView(null);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }, TOAST_MS);
    timer.unref?.();
  };
  let refreshScreens = () => {};
  const attention = createAttention({
    browser, control: () => commands?.control || null, notify, toast, t: text => require('./i18n').t(text),
    bounce: () => { if (!headless) app.dock?.bounce('informational'); },
    onChange: () => refreshScreens(),
  });
  const tabHost = createTabHost({ browser, showNative: !headless, marks, attention, owns: id => Boolean(commands?.control.owners.has(id)) });

  // The indicator: a tab is marked while a command works in it and a few seconds after.
  const lingering = new Map();
  const mark = (id, on) => { const shell = (browser.tabShells || browser.allShells)().find(each => each.tabs.has(id)); if (shell) shell.tabs.setAgent(id, on); };
  function onActivity(id, status) {
    clearTimeout(lingering.get(id));
    if (status === 'working') { mark(id, true); lingering.delete(id); return; }
    const timer = setTimeout(() => { lingering.delete(id); mark(id, false); }, INDICATOR_LINGER_MS);
    if (timer.unref) timer.unref();
    lingering.set(id, timer);
  }
  const unmarkAll = () => { for (const [id, timer] of lingering) { clearTimeout(timer); mark(id, false); } lingering.clear(); };

  let commands = null;
  let bridge = null;
  let pairingWindow = null;
  let ready = null;
  // Item 2.5: the banner, the panel, the overlay and the questions.
  const screens = createGateScreens({
    electron, browser, marks, attention, control: () => commands?.control || null,
    request: (method, params) => (bridge ? bridge.request(method, params) : Promise.reject(new Error('Not connected to T-Agent'))),
  });
  refreshScreens = screens.refresh;
  // A page of a session's tab that opens a tab or a window: it stays in the background and belongs to the session.
  browser.setSessionPages?.({
    covered: id => Boolean(commands?.control.covered(id)),
    opened: (from, to) => { commands?.control.openedBy(from, to); },
  });
  browser.onTabEvent((name, payload) => {
    if (name === 'closed' && !payload.moved) commands?.forget(payload.id);
    // A tab that reached a local file (its own page went back to one the person had opened) leaves its session.
    if (name === 'url' && isFileUrl(payload.url)) commands?.hide(payload.id);
    screens.refresh();
  });

  const publicState = () => {
    const state = bridge ? bridge.state() : { status: 'off', paired: false, serverName: '', error: '' };
    return { status: state.status, paired: state.paired, serverName: state.serverName, error: state.error, enabled };
  };
  const tellWindow = () => {
    if (pairingWindow && !pairingWindow.isDestroyed()) pairingWindow.webContents.send(CHANNELS.event, publicState());
  };

  // Item E.2: the bookmarks go to the engine of this computer, which shares them with the person's other engines (off with the bridge).
  const sync = enabled && bookmarks ? createBookmarkSync({ fs, store: bookmarks, dataHome, tokenStore: createTokenStore({ fs, dir: userData }) }) : null;

  function start() {
    if (!enabled || bridge) return;
    ready = loadShared().then(shared => {
      commands = createCommands({ host: tabHost, shared, onActivity, onChange: screens.refresh, emit: (event, data) => { if (bridge) bridge.sendEvent(event, data); } });
      // Item 2.4: downloads of agent sessions. data-host.js registered its own listener first, so the file's place is set.
      if (session) session.on('will-download', (_event, item, contents) => { commands.downloadStarted(item, contents); });
    });
    bridge = createBridge({
      fs,
      dataHome,
      tokenStore: createTokenStore({ fs, dir: userData }),
      dispatch: async command => { await ready; return commands.dispatch(command); },
      methods: METHODS,
      features: WIRE_FEATURES,
      name: 'T-Agent Browser',
      version: version || app.getVersion(),
      userAgent: `T-Agent Browser/${version || app.getVersion()} Electron/${process.versions.electron}`,
      onState: state => { if (state.status !== 'online') unmarkAll(); else if (sync) sync.changed(); tellWindow(); screens.refresh(); },
      getHandovers: () => commands?.control.handovers() || [],
      onApprovalAnswer: message => { void commands?.control.remoteAnswer(message).catch(() => {}); },
      onRulesChanged: () => commands?.control.rulesChanged(),
      onDisconnect: () => commands?.control.disconnected(),
      onWelcome: welcome => { if (commands) commands.setWelcome(welcome); else ready.then(() => commands.setWelcome(welcome)); screens.refresh(); },
    });
    bridge.start();
    if (sync) sync.start();
  }
  function stop() { if (bridge) bridge.stop(); if (sync) sync.stop(); unmarkAll(); }

  // The channels of the pairing window: only that window may use them.
  const fromPairingWindow = event => pairingWindow && !pairingWindow.isDestroyed() && event.sender === pairingWindow.webContents && event.senderFrame === event.sender.mainFrame;
  ipcMain.handle(CHANNELS.state, event => { if (!fromPairingWindow(event)) throw new Error('Not allowed'); return publicState(); });
  ipcMain.handle(CHANNELS.pair, async (event, code) => {
    if (!fromPairingWindow(event)) throw new Error('Not allowed');
    if (!bridge) return { ok: false, code: 'BRIDGE_OFF', message: 'The connection to T-Agent is switched off in this run' };
    try { const done = await bridge.pair(String(code == null ? '' : code).slice(0, 40)); return { ok: true, serverName: done.serverName }; } catch (error) {
      const known = error instanceof PairingError;
      return { ok: false, code: known ? error.code : 'PAIRING_FAILED', message: known ? error.message : 'Pairing failed' };
    }
  });
  ipcMain.handle(CHANNELS.unpair, event => { if (!fromPairingWindow(event)) throw new Error('Not allowed'); if (bridge) bridge.unpair(); return publicState(); });

  // The small window: the state, a field for the code ("Enter this code in T-Agent Browser when it asks to pair" of Settings), and Forget.
  function openPairing() {
    if (pairingWindow && !pairingWindow.isDestroyed()) { pairingWindow.show(); pairingWindow.focus(); return pairingWindow; }
    pairingWindow = new BrowserWindow({
      width: 420, height: 380, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: !headless,
      title: 'T-Agent connection', backgroundColor: '#121212',
      webPreferences: { preload: path.join(__dirname, 'pairing-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
    });
    pairingWindow.removeMenu?.();
    pairingWindow.webContents.on('will-navigate', event => event.preventDefault());
    pairingWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    pairingWindow.on('closed', () => { pairingWindow = null; });
    pairingWindow.loadFile(path.join(__dirname, '..', 'ui', 'pairing.html'));
    return pairingWindow;
  }

  // Whether an agent session holds a tab (its input is kept off the page, or its own input is arriving): the menus of tab-menus.js and context-menu.js ask.
  const holds = (tabId, contents) => Boolean(commands?.control.covered(tabId)) || Boolean(contents && marks.busy(contents));

  // Whether a session owns the tab of this web contents at all, also one the person took over: a local file opens elsewhere.
  const ownsContents = contents => { const id = tabHost.tabIdOf(contents); return id !== null && (tabHost.opening.has(id) || Boolean(commands?.control.owners.has(id))); };

  // Whether an agent session has the tab of this web contents now: choices that only the person may make are refused from it (toolbar-host.js, data-host.js).
  const holdsContents = contents => {
    for (const shell of (browser.tabShells || browser.allShells)()) {
      const tab = shell.tabs.tabOf(contents);
      if (!tab) continue;
      return holds(tab.id, contents) || shell.tabs.list().tabs.some(item => item.id === tab.id && item.agent === true);
    }
    return false;
  };
  const isAgentDownload = (item, contents) => Boolean(contents && holdsContents(contents)) || Boolean(commands && commands.downloadClaimed(item, contents));

  // What the site rules need to know about a tab (site-host.js): a session holds it (and the person did not take it over), and its cover is up.
  function agentState(contents) {
    const id = tabHost.tabIdOf(contents);
    const control = commands?.control;
    if (id === null) return { held: false, covered: false };
    if (tabHost.opening.has(id)) return { held: true, covered: true };
    const held = Boolean(control) && control.owners.has(id) && !control.takenOver.has(id);
    return { held, covered: held && control.covered(id) };
  }
  // A line in the session panel's steps: what was refused while the session had the tab.
  function agentNote(contents, sentence) {
    const id = tabHost.tabIdOf(contents);
    if (id !== null) commands?.control.note(id, sentence);
  }

  // The diagnostics go to the engine over the same socket (diag-host.js).
  const diagnosticsPipe = {
    isOnline: () => Boolean(bridge && bridge.isOnline()),
    engineId: () => (bridge && bridge.welcome().engine ? bridge.welcome().engine.instance_id : null),
    upload: events => bridge.request('diag.upload', { events }),
  };

  // The Dock: the first tab that waits comes to the person. Resolves to false when none does.
  const openWaiting = () => attention.openNext();

  return { openWaiting, attention, notices, diagnosticsPipe, holds, holdsContents, ownsContents, isAgentDownload, enabled, start, stop, agentState, agentNote, bookmarksChanged: () => { if (sync) sync.changed(); }, state: publicState, openPairing, menuHandlers: { openPairing: () => { openPairing(); } }, tabHost, CHANNELS };
}

module.exports = { sessionMaySee, createTabHost, createBridgeHost, CHANNELS, SCRIPT_WORLD, INDICATOR_LINGER_MS };
