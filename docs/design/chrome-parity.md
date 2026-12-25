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
| 1 | The user agent names Electron and the app, so some sites refuse the browser or serve a reduced page | Batch 1 |
| 2 | A PDF link is downloaded: there is no PDF viewer in a tab | Batch 1 |
| 3 | Local files cannot be opened (`file:`, File > Open File, a document from Finder) | Batch 1 |
| 4 | No private window | Batch 1 |
| 5 | The lock opens the Site settings page; there is no page info bubble | Batch 1 |
| 6 | Cmd+D adds the bookmark without a bubble to rename it or choose its folder | Batch 1 |
| 7 | No tab search (Shift+Cmd+A) | Batch 1 |
| 8 | The address suggestions hide the page instead of lying over it | Batch 1 |
| 9 | No stored site icons: the New Tab tiles, the history and the bookmarks show letters | Batch 1 |
| 10 | Menu gaps: Open File, New Private Window, JavaScript Console, Clear Browsing Data, the recently visited pages in the History menu | Batch 1 |
| 11 | No saved passwords and no autofill of the app's own (item 3.1; the Bitwarden extension is the way for now, item E.3) | Later |
| 12 | Tab groups, tab hover cards, dragging a tab onto another window's strip, drag and drop in the bookmarks bar and manager, Bookmark All Tabs | Later |
| 13 | Translate, reader mode, reading list, global media controls, a task manager, memory saver | Later |
| 14 | Settings: fonts, start pages, third-party cookies, HTTPS first, a warning before quitting; a light theme | Later |
| 15 | Extensions: items in the page menu, pinning buttons, `chrome.sidePanel`, `declarativeNetRequest`, native messaging | Later |
| 16 | Widevine (protected video), Web Push | Not possible in Electron |
| 17 | Google account sync, several profiles, Touch ID passkeys, automatic updates | Decided against (see browser-app.md and repository-and-releases.md) |

## Batch 1

The jobs run one after another because they change the same files (`main/menu.js`, `main/tabs.js`, `main/window.js`, `main/index.js`).

### 1. A user agent like Chrome's

Pages get Chrome's user agent for the same Chromium version: Electron's default without the app's token and without `Electron/<version>`.
It is set once at the start (`app.userAgentFallback`), before any session exists. The client hints (`Sec-CH-UA`, `navigator.userAgentData`)
stay Chromium's: the app does not claim the "Google Chrome" brand. The bridge to the engine keeps naming the app in its own hello message.
A person checks Google sign-in and the Chrome Web Store page after the change.

### 2. PDF files in a tab

Chromium's PDF viewer is turned on for tabs (`plugins: true`). A PDF link opens in the tab; the viewer's own bar has download and print.

### 3. Local files

- Only the person opens a local file: File > Open File (Cmd+O), a path or a `file:` address typed in the address field, a document opened
  from Finder, and what follows from those (the last session, Reopen Closed Tab, Duplicate).
- A web page can never send a tab to `file:`. An agent session can never open one, a tab that shows a local file is not listed to agent
  sessions, and a local file never opens in a tab a session holds: it opens in a new tab.
- In such a tab, links between local files work, and so does a link to the web.
- The address field shows a "File" chip in place of the lock, and the path. In this version a local page has no star and no history entry,
  and it gets none of the permissions a site can be asked about.

### 4. Private windows (item 3.2)

- File > New Private Window (Shift+Cmd+N), and "Open Link in Private Window" in the link menu.
- All private windows share one session that lives in memory. When the last private window closes, its cookies, storage and cache are removed.
- Not kept: history, the closed-tab list, the window in the saved session, zoom changes, answers to permission questions.
  Kept: downloaded files and bookmarks the person adds.
- Agent sessions never see a private window or its tabs, and a session's new tab never opens in one. Extensions do not run there. The
  diagnostics and the debug log record nothing from it. A link from another program opens in a normal window.
- The window is tinted and its toolbar carries a "Private" chip. Its New Tab page says what is kept and what is not.
- A tab cannot move between a private and a normal window. The browser's own pages (History, Settings and the others) open in a normal window.

### 5. The bubble layer

One transparent view per window above the pages (as the gate overlay is), showing one bubble at a time. It closes on Escape, on a click
outside, when the tab changes or navigates, and when the window loses focus. What it shows:

- Page info (the lock): the connection state, the site's permissions with their choices, the number of cookies, and a link to Site settings.
- The bookmark bubble (the star, Cmd+D): the name, the folder, Remove and Done.
- Tab search (Shift+Cmd+A, the button at the end of the tab strip): the open tabs of every normal window and the recently closed ones.
- The address suggestions, so the page stays visible under them.

### 6. Site icons

The icon of each visited site is stored by host in the profile (private windows never write). The New Tab tiles, the history, the bookmarks
bar and manager, tab search and the History menu show it, with the letter as the fallback.

### 7. Menu and shortcut gaps

File > Open File (Cmd+O) and New Private Window (Shift+Cmd+N), View > JavaScript Console (Option+Cmd+J), History > Clear Browsing Data
(Shift+Cmd+Delete) and the recently visited pages, Window > Search Tabs (Shift+Cmd+A).

## To be checked by a person

Electron cannot be started by the automatic tests for everything. After batch 1 a person checks: Google sign-in, the Chrome Web Store page,
printing from the PDF viewer, a document opened from Finder, and a private window next to a normal one.
