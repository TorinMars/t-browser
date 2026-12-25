'use strict';
// What tab search lists (main/bubbles.js, kind tabSearch; ui/TabSearch.jsx draws it): the tabs of this window in the order of the strip, then the
// tabs of the other windows of the same kind, then the tabs closed last. Pure: it asks the window manager, and hands out for each tab only what a
// row needs. A normal window never gets anything of a private one, and a private window has no closed tabs. "Tab search" in
// docs/design/browser-app-bubbles.md.
const CLOSED_LIMIT = 5;

const rowOf = (shell, tab) => ({
  id: tab.id,
  windowId: shell.id,
  title: tab.title || '',
  url: tab.url || '',
  favicon: tab.favicon || null,
  audible: tab.audible === true,
  muted: tab.muted === true,
  agent: !shell.private && tab.agent === true,
});

// `own` is the window of the list, `shells` every window it may list.
function tabRows(own, shells) {
  const ordered = [own, ...shells.filter(shell => shell.id !== own.id)];
  return ordered.flatMap(shell => shell.tabs.list().tabs.map(tab => rowOf(shell, tab)));
}

// The closed tabs, newest first: a key to reopen one by, when it was closed, and the stored icon of its site when there is one.
const closedRows = (entries, iconOf = () => null) => entries.slice(0, CLOSED_LIMIT).map(entry => {
  const icon = iconOf(entry.url);
  return { key: entry.key, title: entry.title || '', url: entry.url, at: entry.closedAt, ...(icon ? { icon } : {}) };
});

function searchData(browser, shell, now, iconOf) {
  const inPrivate = shell.private === true;
  const shells = inPrivate ? browser.everyShell().filter(each => each.private) : browser.allShells();
  return { private: inPrivate, windowId: shell.id, now, tabs: tabRows(shell, shells), closed: inPrivate ? [] : closedRows(browser.closedList(CLOSED_LIMIT), iconOf) };
}

module.exports = { searchData, tabRows, closedRows, CLOSED_LIMIT };
