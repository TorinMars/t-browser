# T-Agent Browser: private windows

Item 4 of [chrome-parity.md](chrome-parity.md) and item 3.2 of [browser-app.md](browser-app.md). Built in v3.3.0.

## The rules as built

- **Opening.** File > New Private Window (Shift+Cmd+N), and "Open Link in Private Window" in the link menu of a normal window. In a private
  window, "Open Link in New Window", a page that asks for a window, and a tab dragged out all make another private window.
- **One session.** All private windows share `session.fromPartition('tagent-private', { cache: false })`, which lives in memory. It is made when
  the first private window opens. When the last one has closed, the popups left over are closed and its storage, cache, code cache,
  authentication and host caches are removed; a new private window loads nothing until that is done. Connections are left open while a download
  of a private window still runs.
- **Not kept.** No history entry, no entry in the closed-tab list, no place in the session file, no saved zoom change (the saved zoom of a site
  is applied), no saved permission answer. The profile's saved permission answers do not apply: the person is asked, and "Block" or "Allow"
  counts until the private session ends. A certificate exception and an HTTP sign-in are the private session's own. No word is added to the
  dictionary. Nothing typed is sent for search suggestions before Return.
- **Tab icons.** The window's own page uses the app's default session, so it never gets the address of an icon: the main process fetches it with
  the private session and hands the page a `data:` address. Without an icon the strip shows the first letter.
- **Kept on purpose.** A downloaded file. Its entry is in the downloads list while the private session lives and is never written to the list's
  file. A tab of an agent session does not get these entries. A bookmark added in a private window is a normal bookmark (and syncs like one).
- **Agent sessions** never learn that a private window exists: its tabs are not listed, no method acts on them, there is no gate overlay and no
  session panel there, no event about them reaches a listener, and a tab a session opens goes to a normal window. Window and tab ids of private
  windows come from ranges of their own, so normal ids show no gaps. There is no opt-in.
- **Extensions** do not run in the private session and hear nothing of its tabs. The toolbar has no extension or store button.
- **Not recorded.** The diagnostics, the debug log and the recorder take nothing from a private window.
- **Other programs.** A link from another program and a document from Finder open in a normal window. File > Open File acts on the window in
  front, also a private one.
- **Browser pages.** The private session serves the New Tab page only, in its private form. History, Downloads, Bookmarks, Settings, Site
  settings, Extensions and Import open in a normal window. The address of the private page is not passed to them.
- **Tabs do not cross** between a private and a normal window.
- **Look.** Tab strip `#2a1b3d`, toolbar and active tab `#32224a`, address field and New Tab page `#1c1229`, accent `#b39ddb`, a "Private" chip.

## How it fails closed

`browser.allShells()`, `frontWindow()` and `shellOf()` of `window.js` answer for normal windows only, and tab events, the extension observer and
the session file get only those. Private windows are behind separate readers (`everyShell()`, `frontAny()`, `everyShellOf()`), so a module that
is not listed as "yes" below does not see them, also one written later. `main/private-session.js` owns the session: modules register what they
install on it (`onSetup`) and what they drop when it ends (`onEnd`).

| Module | What it does | Private windows | Why |
|---|---|---|---|
| `window.js` | windows, tab moves, session file, closed tabs, IPC | yes, kept apart | tabs work; nothing is written |
| `tabs.js` | the tabs of a window | yes | icons as data; browser pages go to a normal window |
| `private-session.js` | the private session and its clean-up | yes | |
| `permissions.js`, `site-host.js` | permission questions, certificate, failed load, crash, HTTP sign-in | yes, own answers | pages work as normal |
| `internal-pages.js` | serves the browser's pages | New Tab only | the other pages show the profile's data |
| `data-host.js` | history, bookmarks, downloads, settings | bookmarks, downloads, suggestions from history; records no history | rules above |
| `downloads.js` | downloads and their list | yes, never written | files stay |
| `toolbar-host.js` | menus of the toolbar, search suggestions, New Tab | yes, no engine suggestions, no tiles | nothing typed is sent |
| `gestures.js`, `page-actions.js` | swipe, find, zoom, print | yes, zoom in memory | pages work as normal |
| `menu.js`, `links.js` | the menu bar, opening addresses | the menu acts on the window in front | links from outside use a normal window |
| `context-menu.js`, `tab-menus.js`, `bookmark-menus.js` | right click menus | yes | |
| `bubbles.js` | page info and the bookmark bubble | yes, own cookies and answers | the person's own, nothing written but a bookmark |
| `overlay.js` | the agent gate over a tab | no | no agent sessions there |
| `bridge-host.js`, `bridge-commands.js`, recorder | what agent sessions see and do | no | rule above |
| `extensions.js` | Chrome extensions | no | rule above |
| `diag-host.js`, `debug-log-host.js` | logs | no | nothing is recorded |
| passkey script of `debug-log-host.js` | records passkey calls | no | a recording of its own |

## What is not done

- A passkey or other choice macOS itself keeps, and what macOS records about a downloaded file, are outside the app.
- Certificate decisions Chromium caches inside its network service have no call to remove them; they end with the app.
- No opt-in that lets an agent session use a private window.
- No separate private form of History or Downloads.
