'use strict';
// The preload of the bubble view above a page (ui/bubble.html, main/bubbles.js). Only what its bubbles need: its own state, size and close,
// the changes of the bookmark it shows and of the permissions of the site it shows, the rows of tab search and of the address
// suggestions, and what the folder tree of the bookmarks bar asks for. The main process checks every request again (the bubble's kind and what it is about). The names match ipc-surface.js.
const { contextBridge, ipcRenderer } = require('electron');

// The language of the Settings page, stored where i18n.js reads it before the page's scripts run (language-host.js).
const applyLanguage = lang => { try { window.localStorage.setItem('ta-lang', lang === 'zh' ? 'zh' : 'en'); } catch { /* storage blocked: English */ } };
applyLanguage(ipcRenderer.sendSync('i18n:language'));

const text = value => String(value ?? '');
const number = value => (Number.isFinite(value) ? value : 0);

contextBridge.exposeInMainWorld('tagentBrowser', Object.freeze({
  bubble: Object.freeze({
    state: () => ipcRenderer.invoke('bubble:state'),
    on(callback) {
      if (typeof callback !== 'function') throw new Error('A function is needed');
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('bubble:event', listener);
      return () => { ipcRenderer.removeListener('bubble:event', listener); };
    },
    size: (opening, height) => ipcRenderer.invoke('bubble:size', number(opening), number(height)),
    draft: (opening, value) => ipcRenderer.invoke('bubble:draft', number(opening), { title: text(value && value.title), parentId: text(value && value.parentId) }),
    close: reason => ipcRenderer.invoke('bubble:close', text(reason)),
  }),
  // Tab search.
  tabs: Object.freeze({
    go: (windowId, id) => ipcRenderer.invoke('bubble:tab-go', number(windowId), number(id)),
    close: (windowId, id) => ipcRenderer.invoke('bubble:tab-close', number(windowId), number(id)),
    reopen: key => ipcRenderer.invoke('bubble:tab-reopen', number(key)),
  }),
  // The tree of a bookmarks bar folder.
  tree: Object.freeze({
    pointer: where => ipcRenderer.invoke('bubble:tree-pointer', text(where)),
    open: (id, background) => ipcRenderer.invoke('bubble:tree-open', text(id), Boolean(background)),
    openAll: id => ipcRenderer.invoke('bubble:tree-open-all', text(id)),
  }),
  menus: Object.freeze({
    bookmarkItem: (id, point) => ipcRenderer.invoke('menu:bookmark-item', text(id), { x: Math.round(number(point && point.x)), y: Math.round(number(point && point.y)) }),
  }),
  // The address field's suggestions.
  suggestions: Object.freeze({
    pick: url => ipcRenderer.invoke('bubble:pick', text(url)),
    hover: index => ipcRenderer.invoke('bubble:hover', number(index)),
  }),
  bookmarks: Object.freeze({
    update: (id, patch) => ipcRenderer.invoke('bookmarks:update', text(id), { title: text(patch && patch.title) }),
    move: (id, target) => ipcRenderer.invoke('bookmarks:move', text(id), { parentId: text(target && target.parentId) }),
    remove: id => ipcRenderer.invoke('bookmarks:remove', text(id)),
  }),
  site: Object.freeze({
    set: (origin, kind, value) => ipcRenderer.invoke('site:set', text(origin), text(kind), text(value)),
    remove: origin => ipcRenderer.invoke('site:remove', text(origin)),
    settings: () => ipcRenderer.invoke('chrome:site-settings'),
  }),
}));
