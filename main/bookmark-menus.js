'use strict';
// The native right click menu of the bookmarks bar and of the folder tree ("Bookmarks bar" in docs/design/browser-app-data.md). The folders
// themselves open as a tree over the page (main/bubbles.js, main/bookmark-tree.js). The template is pure (test/browser-app-context-menu.test.js).
const { MENU_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');
const { internalPageUrl } = require('./tab-model');
const { BAR } = require('./bookmarks');

const MAX_DEPTH = 10;
const MAX_OPEN_ALL = 100;
const sep = () => ({ type: 'separator' });
const item = (action, label, extra = {}) => ({ action, label, ...extra });

// Every bookmark under a node of the store's tree, in order.
function bookmarksUnder(node) {
  return (node.children || []).flatMap(child => (child.kind === 'folder' ? bookmarksUnder(child) : [child]));
}

function findNode(nodes, id) {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = node.children && findNode(node.children, id);
    if (found) return found;
  }
  return null;
}

// The right click menu: `node` is the item under the pointer (null: the bar itself).
function itemTemplate(node) {
  const folder = node && node.kind === 'folder';
  const target = node && !folder;
  return [
    ...(target ? [item('openTab', 'Open in New Tab', { args: [node.url] }), item('openWindow', 'Open in New Window', { args: [node.url] })] : []),
    ...(folder ? [item('openAll', 'Open All ({1})', { vars: [bookmarksUnder(node).length], enabled: bookmarksUnder(node).length > 0, args: [node.id] })] : []),
    ...(node ? [sep(), item('edit', 'Edit\u2026', { args: [node.id] }), item('delete', 'Delete', { args: [node.id] }), sep()] : []),
    item('addPage', 'Add Page\u2026', { args: [folder ? node.id : node ? node.parentId : BAR] }),
    item('addFolder', 'Add Folder\u2026', { args: [folder ? node.id : node ? node.parentId : BAR] }),
    sep(),
    item('toggleBar', 'Show Bookmarks Bar', { checked: true }),
  ];
}

// The address of the bookmark manager that shows a folder, or opens its dialog for a record or a new one.
function managerUrl(query) {
  return `${internalPageUrl('bookmarks')}?${new URLSearchParams(query).toString()}`;
}

// createBookmarkMenus({ electron, browser, popup, store, treeMenu })
//   treeMenu  (event, id) => { shell, x, y, release() } when the sender is the folder tree and shows that record, else null (bubbles.js). The
//             tree stays open while the menu is.
function createBookmarkMenus({ electron, browser, popup, store, treeMenu = () => null }) {
  const point = value => (value && Number.isInteger(value.x) && Number.isInteger(value.y) ? value : null);
  const node = id => (typeof id === 'string' ? findNode(store.tree(), id) : null);

  function run(shell, action, [value]) {
    const activeId = shell.tabs.list().activeId;
    const openTab = (url, activate) => shell.tabs.create(url, { activate, internal: true });
    const manager = query => openTab(managerUrl(query), true);
    const actions = {
      openTab: () => openTab(value, false),
      openWindow: () => browser.openWindow({ startUrl: value, ...(shell.private ? { private: true } : {}) }),
      openAll: () => { const folder = node(value); if (folder) for (const each of bookmarksUnder(folder).slice(0, MAX_OPEN_ALL)) openTab(each.url, false); },
      edit: () => { const found = store.get(value); if (found) manager({ folder: found.parentId, edit: value }); },
      delete: () => {
        const found = store.get(value);
        const ids = found ? store.remove(value) : [];
        if (ids.length && !shell.win.isDestroyed()) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.bookmarkDeleted, payload: { ids, title: found.title } });
      },
      addPage: () => {
        const tab = shell.tabs.list().tabs.find(each => each.id === activeId);
        // The manager of a private window opens in a normal one, whose session file keeps the address: the private page is not in it.
        manager({ folder: value, add: 'bookmark', ...(!shell.private && tab && /^https?:/i.test(tab.url) ? { url: tab.url, title: tab.title } : {}) });
      },
      addFolder: () => manager({ folder: value, add: 'folder' }),
      toggleBar: () => browser.toggleBookmarksBar(),
    };
    actions[action]();
  }
  const show = (shell, template, at, onClose) => popup({ win: shell.win, kind: 'bookmarkItem', template, point: point(at), onClose, run: (action, args) => run(shell, action, args) });

  electron.ipcMain.handle(MENU_CHANNELS.bookmarkItem, (event, id, at) => {
    const template = () => itemTemplate(id == null ? null : node(id));
    const tree = treeMenu(event, id); // the point is in the tree's view, the menu is placed in the window
    if (tree) {
      const spot = point(at);
      void show(tree.shell, template(), spot && { x: spot.x + tree.x, y: spot.y + tree.y }, tree.release);
      return true;
    }
    const shell = (browser.everyShellOf || browser.shellOf)(event); // the bar of a private window too
    if (!shell) throw new Error('Not allowed');
    void show(shell, template(), at);
    return true;
  });
}

module.exports = { itemTemplate, bookmarksUnder, findNode, managerUrl, createBookmarkMenus, MAX_DEPTH, MAX_OPEN_ALL };
