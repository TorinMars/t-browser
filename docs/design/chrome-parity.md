# Closer to Chrome: what differs and what is planned

Written on 2026-12-25 against v3.1.0. A person who moves from Chrome to T-Agent Browser should find the things they use every day. This
document lists what Chrome has that the app lacks, what is planned and in which order, and what will not be done. Each item links to the
document that holds its design once it is built. The screens are in the T-Agent prototype `pr-slhbmzgi9v`, screens 9 to 18.

## What the app already has

Tabs (pin, mute, duplicate, reorder, move to a new window, reopen a closed tab, the last session at the start), several windows, the address
field with search, suggestions and completion, find in page, zoom per site, full screen, print, Save Page As, View Source, Developer Tools,
history, bookmarks (bar, manager, import from Chrome, the same bookmarks on every engine), downloads, the New Tab page, site permissions and
their settings page, the pages for certificate problems, failed loads and crashes, the HTTP sign-in window, Chrome extensions from the Chrome
Web Store, English and Chinese. Chrome has no counterpart to the agent sessions that work in tabs.

## What Chrome has and the app lacks

| # | Difference | State |
|---|---|---|
| 1 | The user agent names Electron and the app, so some sites refuse the browser or serve a reduced page | Built in v3.2.0 |
| 2 | A PDF link is downloaded: there is no PDF viewer in a tab | Built in v3.2.0 |
| 3 | Local files cannot be opened (`file:`, File > Open File, a document from Finder) | Built in v3.2.0 |
| 4 | No private window | Built in v3.3.0 |
| 5 | The lock opens the Site settings page; there is no page info bubble | Built in v3.4.0 |
| 6 | Cmd+D adds the bookmark without a bubble to rename it or choose its folder | Built in v3.4.0 |
| 7 | No tab search (Shift+Cmd+A) | Built in v3.5.0 |
| 8 | The address suggestions hide the page instead of lying over it | Built in v3.5.0 |
| 9 | No stored site icons: the New Tab tiles, the history and the bookmarks show letters | Built in v3.6.0 |
| 10 | Menu gaps: Open File, New Private Window, JavaScript Console, Clear Browsing Data, the recently visited pages in the History menu | Built in v3.2.0; New Private Window in v3.3.0; Search Tabs in v3.5.0 |
| 11 | No saved passwords and no autofill of the app's own (item 3.1; the Bitwarden extension is the way for now, item E.3) | Later |
| 12 | Tab groups, tab hover cards, dragging a tab onto another window's strip, drag and drop in the bookmarks bar and manager, Bookmark All Tabs | Later |
| 13 | Translate, reader mode, reading list, global media controls, a task manager, memory saver | Later |
| 14 | Settings: fonts, start pages, third-party cookies, HTTPS first, a warning before quitting; a light theme | Later |
| 15 | Extensions: items in the page menu, pinning buttons, `chrome.sidePanel`, `declarativeNetRequest`, native messaging | Later |
| 16 | Widevine (protected video), Web Push | Not possible in Electron |
| 17 | Google account sync, several profiles, Touch ID passkeys, automatic updates | Decided against (see browser-app.md and repository-and-releases.md) |

## Batch 1

The jobs run one after another because they change the same files (`main/menu.js`, `main/tabs.js`, `main/window.js`, `main/index.js`).

### 1. A user agent like Chrome's (built in v3.2.0)

Pages and the app's own requests get Chrome's user agent for the same Chromium version: Electron's default without the app's token and
without `Electron/<version>`. The client hints stay Chromium's. The bridge keeps naming the app in its hello message. A person checks
Google sign-in and the Chrome Web Store page. See "User agent" in [browser-app-shell.md](browser-app-shell.md).

### 2. PDF files in a tab (built in v3.2.0)

Chromium's PDF viewer is on in tabs and popup windows. A PDF opens in the tab, the viewer's bar has download and print, and Save Page As
saves the file itself. See "PDF files" in [browser-app-shell.md](browser-app-shell.md).

### 3. Local files (built in v3.2.0)

The person opens a local file by File > Open File, a typed path or `file:` address, or Finder; a web page and an agent session cannot, and
agent sessions do not see a tab that has opened one, until it closes. The rules are in "Local files" in [browser-app-shell.md](browser-app-shell.md). Not done: View Source
of a local file, and Open Link in New Window for a local link.

### 4. Private windows (item 3.2)

Built in v3.3.0; the rules as built are in [browser-app-private.md](browser-app-private.md).

- File > New Private Window (Shift+Cmd+N), and "Open Link in Private Window" in the link menu.
- All private windows share one session that lives in memory. When the last private window closes, its cookies, storage and cache are removed.
- Not kept: history, the closed-tab list, the window in the saved session, zoom changes, answers to permission questions.
  Kept: downloaded files and bookmarks the person adds.
- Agent sessions never see a private window or its tabs, and a session's new tab never opens in one. Extensions do not run there. The
  diagnostics and the debug log record nothing from it. A link from another program opens in a normal window.
- The window is tinted and its toolbar carries a "Private" chip. Its New Tab page says what is kept and what is not.
- A tab cannot move between a private and a normal window. The browser's own pages (History, Settings and the others) open in a normal window.

### 5. The bubble layer

The layer, page info and the bookmark bubble are built in v3.4.0, tab search and the address suggestions in v3.5.0; the rules as built are in
[browser-app-bubbles.md](browser-app-bubbles.md).

One transparent view per window above the pages (as the gate overlay is), showing one bubble at a time. It closes on Escape, on a click
outside, when the tab changes or navigates, and when the window loses focus. What it shows:

- Page info (the lock): the connection state, the site's permissions with their choices, the number of cookies, and a link to Site settings.
- The bookmark bubble (the star, Cmd+D): the name, the folder, Remove and Done.
- Tab search (Shift+Cmd+A, the button at the end of the tab strip): the open tabs of every normal window and the recently closed ones.
- The address suggestions, so the page stays visible under them.

### 6. Site icons

Built in v3.6.0; the rules as built are in "Site icons" in [browser-app-data.md](browser-app-data.md). The icon of each visited site is stored
by host in the profile (private windows never write). The New Tab tiles, the history, the bookmarks bar and manager, Site settings, tab
search, the address suggestions and the History menu show it.

### 7. Menu and shortcut gaps

Built in v3.2.0: File > Open File (Cmd+O), View > JavaScript Console (Option+Cmd+J), History > Clear Browsing Data (Shift+Cmd+Delete) and
Recently Visited (without icons). Built in v3.3.0: New Private Window (Shift+Cmd+N). Built in v3.5.0: Window > Search Tabs (Shift+Cmd+A).

## To be checked by a person

Electron cannot be started by the automatic tests for everything. After batch 1 a person checks: Google sign-in, the Chrome Web Store page,
printing from the PDF viewer, a document opened from Finder, and a private window next to a normal one.
