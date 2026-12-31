'use strict';
// What the tree of a bookmarks bar folder shows (main/bubbles.js, kind bookmarkTree; ui/BookmarkTree.jsx draws it). Pure: it is given the store's
// tree. "The folder tree" in docs/design/browser-app-bubbles.md.
const { bookmarksUnder, findNode, MAX_DEPTH } = require('./bookmark-menus');

const MAX_IDS = 500;
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 80;

// What a tree is of: one folder ({ folder }), or the items of the bar that do not fit ({ ids }). Null for anything else.
function cleanSource(source) {
  if (!source || typeof source !== 'object') return null;
  if (isId(source.folder)) return { folder: source.folder };
  if (!Array.isArray(source.ids)) return null;
  const ids = source.ids.slice(0, MAX_IDS).filter(isId);
  return ids.length ? { ids } : null;
}

// The name of the button a tree hangs from, as the window's page knows it.
const sourceKey = source => source.folder || 'more';
const sameSource = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// { source key, folder: { id, count } | null, rows, icons } or null when nothing of the source is left. A row is { id, kind, title, url?, icon?,
// count?, children? }; `icon` is an index into `icons`, so that an icon of many rows is sent once. Folders below MAX_DEPTH show nothing.
function treeData(tree, source, iconOf = () => null) {
  const icons = [];
  const indexes = new Map();
  const build = (node, depth) => {
    if (node.kind === 'folder') {
      return {
        id: node.id, kind: 'folder', title: node.title, count: bookmarksUnder(node).length,
        children: depth < MAX_DEPTH ? (node.children || []).map(child => build(child, depth + 1)) : [],
      };
    }
    const row = { id: node.id, kind: 'bookmark', title: node.title, url: node.url };
    const icon = iconOf(node.url);
    if (icon) {
      if (!indexes.has(icon)) indexes.set(icon, icons.push(icon) - 1);
      row.icon = indexes.get(icon);
    }
    return row;
  };
  if (source.folder) {
    const node = findNode(tree, source.folder);
    if (!node || node.kind !== 'folder') return null;
    const built = build(node, 0);
    return { key: sourceKey(source), folder: { id: node.id, count: built.count }, rows: built.children, icons };
  }
  const nodes = source.ids.map(id => findNode(tree, id)).filter(Boolean);
  return nodes.length ? { key: sourceKey(source), folder: null, rows: nodes.map(node => build(node, 1)), icons } : null;
}

// The row of an id in what a tree shows (the folder of the tree itself too), or null: only those are acted on.
function findRow(data, id) {
  if (data.folder && data.folder.id === id) return { id, kind: 'folder' };
  return findNode(data.rows, id);
}

module.exports = { cleanSource, sourceKey, sameSource, treeData, findRow };
