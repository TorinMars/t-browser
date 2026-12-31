'use strict';
// The preload of the browser's own UI window (never of a tab: tabs are untrusted web pages and get no preload at all). It exposes one small,
// explicit object and nothing else: no ipcRenderer, no require. The names match main/ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

// The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
const applyLanguage = lang => { try { window.localStorage.setItem('ta-lang', lang === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ } };
applyLanguage(ipcRenderer.sendSync('i18n:language'));

const EVENT_CHANNEL = 'tabs:event';
const EVENT_NAMES = ['created', 'closed', 'activated', 'title', 'url', 'loading', 'favicon', 'moved', 'flags', 'agent', 'security'];
const COMMAND_CHANNEL = 'page:command';
const COMMAND_NAMES = ['focusAddress', 'openFind', 'found', 'zoom', 'bookmarksBar', 'bookmarkDeleted', 'windowButtons', 'addressDone', 'bubble', 'bookmarkBubble', 'searchTabs', 'suggestionHover', 'update'];

const EXTENSION_EVENT_CHANNEL = 'extensions:event';
const EXTENSION_EVENT_NAMES = ['actions', 'changed'];

const DATA_EVENT_CHANNEL = 'data:event';
const DATA_EVENT_NAMES = ['downloads', 'history', 'bookmarks', 'settings', 'icons'];

// One ipcRenderer listener per channel, however many parts of the UI subscribe: an EventEmitter warns of a leak at the eleventh listener, and the
// UI alone follows eleven tab events. The IPC listener is added with the first subscriber and removed with the last. Returns subscribe(receive),
// which returns the function that ends that subscription. "Event subscriptions of the preload" in docs/design/browser-app-shell.md.
function channelHub(channel) {
  const subscribers = new Set();
  const dispatch = (_event, message) => {
    for (const receive of [...subscribers]) {
      try { receive(message); } catch (error) { console.error(error); } // one failing subscriber does not silence the others
    }
  };
  return receive => {
    const entry = message => receive(message); // a new function each time: the same callback may subscribe twice
    if (!subscribers.size) ipcRenderer.on(channel, dispatch);
    subscribers.add(entry);
    return () => { if (subscribers.delete(entry) && !subscribers.size) ipcRenderer.removeListener(channel, dispatch); };
  };
}
const onTabEvent = channelHub(EVENT_CHANNEL);
const onPageCommand = channelHub(COMMAND_CHANNEL);
const onGate = channelHub('gate:event');
const onExtensionEvent = channelHub(EXTENSION_EVENT_CHANNEL);
const onDataEvent = channelHub(DATA_EVENT_CHANNEL);

const ids = value => (Number.isInteger(value) ? value : -1);
const text = value => String(value ?? '');
const index = value => (Number.isInteger(value) ? value : null);
const spot = value => (value && Number.isInteger(value.x) && Number.isInteger(value.y) ? { x: value.x, y: value.y } : null);
const rect = value => ({ x: Number(value && value.x) || 0, y: Number(value && value.y) || 0, width: Number(value && value.width) || 0, height: Number(value && value.height) || 0 });
const place = value => ({ parentId: typeof (value && value.parentId) === 'string' ? value.parentId : undefined, index: index(value && value.index) });

// The browser's data (item 1.5): the same bookmarks group as the browser's own pages get (internal-preload.js), plus the star and the suggestions.
const bookmarks = Object.freeze({
  tree: () => ipcRenderer.invoke('bookmarks:tree'),
  status: () => ipcRenderer.invoke('bookmarks:status'),
  bar: () => ipcRenderer.invoke('bookmarks:bar'),
  state: url => ipcRenderer.invoke('bookmarks:state', text(url)),
  toggle: (url, title) => ipcRenderer.invoke('bookmarks:toggle', text(url), text(title)),
  add: item => ipcRenderer.invoke('bookmarks:add', { title: text(item && item.title), url: text(item && item.url), ...place(item) }),
  addFolder: item => ipcRenderer.invoke('bookmarks:add-folder', { title: text(item && item.title), ...place(item) }),
  update: (id, patch) => ipcRenderer.invoke('bookmarks:update', text(id), {
    title: typeof (patch && patch.title) === 'string' ? patch.title : undefined, url: typeof (patch && patch.url) === 'string' ? patch.url : undefined,
  }),
  move: (id, target) => ipcRenderer.invoke('bookmarks:move', text(id), place(target)),
  remove: id => ipcRenderer.invoke('bookmarks:remove', text(id)),
  restore: list => ipcRenderer.invoke('bookmarks:restore', Array.isArray(list) ? list.map(text) : []),
  search: query => ipcRenderer.invoke('bookmarks:search', text(query)),
});
// The stored site icons as data: addresses, by host.
const icons = Object.freeze({
  get: hosts => ipcRenderer.invoke('icons:get', Array.isArray(hosts) ? hosts.map(text) : []),
});
const importChrome = Object.freeze({
  profiles: () => ipcRenderer.invoke('import:profiles'),
  run: options => ipcRenderer.invoke('import:run', {
    profile: text(options && options.profile), bookmarks: Boolean(options && options.bookmarks), history: Boolean(options && options.history),
  }),
});
const history = Object.freeze({
  query: options => ipcRenderer.invoke('history:query', { text: text(options && options.text), limit: index(options && options.limit), before: index(options && options.before) }),
  remove: id => ipcRenderer.invoke('history:remove', ids(id)),
  clear: range => ipcRenderer.invoke('history:clear', text(range)),
});
const downloads = Object.freeze({
  list: () => ipcRenderer.invoke('downloads:list'),
  pause: id => ipcRenderer.invoke('downloads:pause', text(id)),
  resume: id => ipcRenderer.invoke('downloads:resume', text(id)),
  cancel: id => ipcRenderer.invoke('downloads:cancel', text(id)),
  retry: id => ipcRenderer.invoke('downloads:retry', text(id)),
  show: id => ipcRenderer.invoke('downloads:show', text(id)),
  open: id => ipcRenderer.invoke('downloads:open', text(id)),
  remove: id => ipcRenderer.invoke('downloads:remove', text(id)),
  clearFinished: () => ipcRenderer.invoke('downloads:clear-finished'),
});
// on('bookmarks', callback) -> a function that stops listening; the callback hears that the data changed and asks again.
function onData(name, callback) {
  if (!DATA_EVENT_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown data event: ${String(name)}`);
  return onDataEvent(message => { if (message && message.name === name) callback(message.payload); });
}

contextBridge.exposeInMainWorld('tagentBrowser', Object.freeze({
  tabs: Object.freeze({
    create: input => ipcRenderer.invoke('tabs:create', typeof input === 'string' ? input : ''),
    close: id => ipcRenderer.invoke('tabs:close', ids(id)),
    activate: id => ipcRenderer.invoke('tabs:activate', ids(id)),
    navigate: (id, input) => ipcRenderer.invoke('tabs:navigate', ids(id), String(input ?? '')),
    back: id => ipcRenderer.invoke('tabs:back', ids(id)),
    forward: id => ipcRenderer.invoke('tabs:forward', ids(id)),
    reload: id => ipcRenderer.invoke('tabs:reload', ids(id)),
    stop: id => ipcRenderer.invoke('tabs:stop', ids(id)),
    list: () => ipcRenderer.invoke('tabs:list'),
    move: (id, index) => ipcRenderer.invoke('tabs:move', ids(id), Number.isInteger(index) ? index : 0),
    detach: (id, point) => ipcRenderer.invoke('tabs:detach', ids(id), point && typeof point === 'object' && Number.isInteger(point.x) && Number.isInteger(point.y) ? { x: point.x, y: point.y } : null),
    moveToWindow: (id, windowId, index) => ipcRenderer.invoke('tabs:move-to-window', ids(id), ids(windowId), Number.isInteger(index) ? index : null),
    reopenClosed: () => ipcRenderer.invoke('tabs:reopen-closed'),
    windows: () => ipcRenderer.invoke('tabs:windows'),
    // on('title', callback) -> a function that stops listening. The callback gets the payload only, never the IPC event.
    on(name, callback) {
      if (!EVENT_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown tab event: ${String(name)}`);
      return onTabEvent(message => { if (message && message.name === name) callback(message.payload); });
    },
  }),
  // Tab flags and native menus (main/tab-menus.js, main/bookmark-menus.js).
  menus: Object.freeze({
    setMuted: (id, muted) => ipcRenderer.invoke('menu:set-muted', ids(id), muted === true),
    tab: id => ipcRenderer.invoke('menu:tab', ids(id)),
    bookmarkItem: (id, point) => ipcRenderer.invoke('menu:bookmark-item', id == null ? null : text(id), spot(point)),
  }),
  // Page tools: the find bar's requests and what the menu asks the UI to do.
  page: Object.freeze({
    find: (text, options) => ipcRenderer.invoke('page:find', String(text ?? ''), {
      forward: !(options && options.forward === false),
      findNext: Boolean(options && options.findNext),
    }),
    stopFind: () => ipcRenderer.invoke('page:stopFind'),
    zoom: () => ipcRenderer.invoke('page:zoom'),
    resetZoom: () => ipcRenderer.invoke('page:reset-zoom'),
    on(name, callback) {
      if (!COMMAND_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown page command: ${String(name)}`);
      return onPageCommand(message => { if (message && message.name === name) callback(message.payload); });
    },
  }),
  // The chrome UI's own state (item 1.4).
  chrome: Object.freeze({
    state: () => ipcRenderer.invoke('chrome:state'),
    siteSettings: () => ipcRenderer.invoke('chrome:site-settings'), // the site settings of the page in front (the address bar's lock)
    suggest: query => ipcRenderer.invoke('suggest:query', text(query)),
    suggestEngine: query => ipcRenderer.invoke('suggest:engine', text(query)),
    addressMenu: options => ipcRenderer.invoke('chrome:address-menu', { canCopy: Boolean(options && options.canCopy) }),
    historyMenu: (id, direction) => ipcRenderer.invoke('chrome:history-menu', ids(id), direction === 'forward' ? 'forward' : 'back'),
    downloads: () => ipcRenderer.invoke('chrome:downloads'),
    downloadsMenu: () => ipcRenderer.invoke('chrome:downloads-menu'),
    update: () => ipcRenderer.invoke('chrome:update'),
    restartToUpdate: () => ipcRenderer.invoke('chrome:update-restart'),
  }),
  bookmarks,
  icons,
  history,
  downloads,
  // The bubbles over the page (main/bubbles.js): the lock, the star and tab search open theirs at the button that was pressed.
  bubble: Object.freeze({
    open: (kind, anchor, options) => ipcRenderer.invoke('bubble:open', text(kind), {
      x: Number(anchor && anchor.x) || 0, y: Number(anchor && anchor.y) || 0, width: Number(anchor && anchor.width) || 0, height: Number(anchor && anchor.height) || 0,
    }, { added: Boolean(options && options.added) }),
    close: reason => ipcRenderer.invoke('bubble:close', text(reason)),
    // The tree of a folder of the bookmarks bar.
    treeEnter: (source, anchor, how) => ipcRenderer.invoke('bubble:tree-enter',
      source && Array.isArray(source.ids) ? { ids: source.ids.map(text) } : { folder: text(source && source.folder) }, rect(anchor), text(how)),
    treeLeave: plain => ipcRenderer.invoke('bubble:tree-leave', Boolean(plain)),
    // The address field's list, drawn over the page: what it holds whenever that changes; no rows close it.
    rows: (anchor, rows, highlight) => ipcRenderer.invoke('bubble:rows', {
      x: Number(anchor && anchor.x) || 0, y: Number(anchor && anchor.y) || 0, width: Number(anchor && anchor.width) || 0, height: Number(anchor && anchor.height) || 0,
    }, (Array.isArray(rows) ? rows : []).map(row => ({ kind: text(row && row.kind), title: text(row && row.title), url: text(row && row.url) })), Number.isInteger(highlight) ? highlight : -1),
  }),
  // Item 2.5: the permission gate's banner and panel (the overlay above a tab has the same group, gate-preload.js).
  gate: Object.freeze({
    state: () => ipcRenderer.invoke('gate:state'),
    action: (name, args) => ipcRenderer.invoke('gate:action', text(name), args && typeof args === 'object' ? { ...args } : {}),
    on(callback) {
      if (typeof callback !== 'function') throw new Error('A function is needed');
      return onGate(state => callback(state));
    },
  }),
  importChrome,
  data: Object.freeze({ on: onData }),
  // Chrome extension support (item E.1): the toolbar buttons and the Extensions page. The main process answers only our own pages.
  extensions: Object.freeze({
    state: () => ipcRenderer.invoke('extensions:state'),
    setSupport: enabled => ipcRenderer.invoke('extensions:set-support', enabled === true),
    loadUnpacked: () => ipcRenderer.invoke('extensions:load-unpacked'),
    installFile: () => ipcRenderer.invoke('extensions:install-file'),
    setEnabled: (key, enabled) => ipcRenderer.invoke('extensions:set-enabled', String(key ?? ''), enabled === true),
    remove: key => ipcRenderer.invoke('extensions:remove', String(key ?? '')),
    actions: () => ipcRenderer.invoke('extensions:actions'),
    actionClick: (extensionId, anchor) => ipcRenderer.invoke('extensions:action-click', String(extensionId ?? ''), {
      x: Number(anchor && anchor.x) || 0, y: Number(anchor && anchor.y) || 0, width: Number(anchor && anchor.width) || 0, height: Number(anchor && anchor.height) || 0,
    }),
    openManager: () => ipcRenderer.invoke('extensions:open-manager'),
    openStore: () => ipcRenderer.invoke('extensions:open-store'),
    checkUpdates: () => ipcRenderer.invoke('extensions:check-updates'),
    reviewUpdate: key => ipcRenderer.invoke('extensions:review-update', String(key ?? '')),
    storePage: () => ipcRenderer.invoke('extensions:store-page'),
    storeInstall: () => ipcRenderer.invoke('extensions:store-install'),
    on(name, callback) {
      if (!EXTENSION_EVENT_NAMES.includes(name) || typeof callback !== 'function') throw new Error(`Unknown extensions event: ${String(name)}`);
      return onExtensionEvent(message => { if (message && message.name === name) callback(message.payload); });
    },
  }),
}));
