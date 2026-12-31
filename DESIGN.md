# T-Browser: design

| Document | What it covers |
|---|---|
| [browser-app.md](docs/design/browser-app.md) | The overview: decisions, build-or-adopt, the process model, packaging and the phase plan. |
| [browser-app-shell.md](docs/design/browser-app-shell.md) | The shell: processes and IPC, the menu bar and shortcuts, tabs and windows, the chrome UI. |
| [browser-app-engine-connection.md](docs/design/browser-app-engine-connection.md) | The engine connection: pairing, the wire, the permission gate drawn in the app, downloads. |
| [browser-app-data.md](docs/design/browser-app-data.md) | Bookmarks, history, downloads, the `tagent-browser://` pages and address suggestions. |
| [browser-app-extensions.md](docs/design/browser-app-extensions.md) | Chrome extension support and Chrome Web Store installs. |
| [browser-app-sites.md](docs/design/browser-app-sites.md) | What websites may do, failed pages, sign-in, clearing browsing data. |
| [browser-app-bubbles.md](docs/design/browser-app-bubbles.md) | The layer over the page: page info, the bookmark bubble and the folder tree of the bookmarks bar. |
| [browser-app-private.md](docs/design/browser-app-private.md) | Private windows: what they keep, what sees them, the module table. |
| [browser-app-diagnostics.md](docs/design/browser-app-diagnostics.md) | What is recorded about errors, and the local debug log. |
| [browser-app-updates.md](docs/design/browser-app-updates.md) | How a Mac installs the app, and how the app updates itself. |
| [chrome-parity.md](docs/design/chrome-parity.md) | What Chrome has that the app lacks: what is planned, in which order, and what will not be done. |
| [repository-and-releases.md](docs/design/repository-and-releases.md) | The two repositories, the copies and how a release is made. |

## Paths

The documents were written in t-agent. Paths of the app are now relative to the root of this repository:

| In t-agent | Here |
|---|---|
| `apps/browser/` | the repository root |
| `lib/browser-shared/` | `shared/` (a copy) |
| `extensions/chrome/page.js` | `shared/recorder-page.js` (a copy) |
| `scripts/h5-shell/`, `public/js/` files the UI needs | `vendor/t-agent/...` (copies) |
| `scripts/test-browser-ui-browser.cjs`, `scripts/test-browser-pages-browser.cjs` | `test/browser-app-ui-browser.test.js`, `test/browser-app-pages-browser.test.js` |
| `lib/browser-app-source.js`, `lib/swift-toolchain.js`, `scripts/build-browser-*.js`, `scripts/browser-app*`, `test/browser-app-*`, `docs/design/browser-app*.md` | the same paths |

Other paths in the documents and in code comments (`services/...`, `routes/...`, `extensions/chrome/...`, other scripts, tests and design documents)
are files of [t-agent](https://github.com/TorinMars/t-agent).

## Recent versions

- **3.0.0** (2026-12-24): The app in its own repository: release tooling, the source archive and its pin
- **3.0.1** (2026-12-25): Bring the copies of t-agent files up to date with t-agent 2.348.0, count the certificate script among the build inputs and stop the ignore rule from covering the built UI
- **3.1.0** (2026-12-25): The app is installed and updated from its own repository and releases are plain
- **3.2.0** (2026-12-25): Pages see Chrome's user agent, PDF files open in a tab, the person can open local files, and the menu gained Open File, JavaScript Console, Clear Browsing Data and Recently Visited
- **3.2.1** (2026-12-25): A tab that opened a local file stays the person's until it closes, a tab still recorded never opens one, what is collected from a hidden tab stops, and local file paths are never sent for search suggestions
- **3.2.2** (2026-12-25): Take back ends a session's recording and network capture at once, a recorded tab says so, and file: with one slash is a local file
- **3.3.0** (2026-12-25): Private windows: File > New Private Window keeps no history, cookies or tabs, and agent sessions and extensions cannot see it
- **3.4.0** (2026-12-25): Page info opens at the lock and a bookmark bubble at the star and Cmd+D, both over the page
- **3.5.0** (2026-12-25): Search Tabs (Shift+Cmd+A) lists and filters the open and recently closed tabs, and the address suggestions now lie over the page instead of hiding it
- **3.6.0** (2026-12-25): The browser keeps each site's icon and shows it on the New Tab page, in the history, the bookmarks, tab search, the address suggestions and the History menu
- **3.6.1** (2026-12-25): A stored site icon is kept only while the site is in the history or the bookmarks, and a tab that loads a site again stores its icon again
- **3.7.0** (2026-12-28): Check for Updates in the application menu: the installed app downloads the newest version, builds it while you browse and swaps itself in after a restart
- **3.7.1** (2026-12-28): Import from Chrome also reads the bookmarks of a signed-in Google account (AccountBookmarks), and says so when a profile has none
- **3.7.2** (2026-12-28): A new tab, a new window and a new private window leave the cursor in the address bar
- **3.7.3** (2026-12-28): Making T-Agent Browser the default no longer shows a false error when macOS has set both http and https at once
- **3.7.4** (2026-12-28): Sessions can be told apart: the list shows each session's own name, task, state and last browser use, and the banner and questions say name and task
- **3.8.0** (2026-12-28): Agent sessions work in the background: their tabs never change your window, active tab or focus; when you are needed you get a notification and the tab joins your window only after you click, then goes back
- **3.9.0** (2026-12-29): Every bookmark syncs through T-Agent between computers, up to 200,000, and says when the limit is reached.
- **3.9.1** (2026-12-30): Dark site icons such as GitHub's now show on the dark tabs: every site icon has a thin light outline
- **3.9.2** (2026-12-30): New app icon
- **3.9.3** (2026-12-30): New app icon from the owner's drawing
- **3.9.4** (2026-12-30): New app icon: the earth with a ring
- **3.9.5** (2026-12-30): New app icon: the earth on a light background
- **3.10.0** (2026-12-31): The app is now called T-Browser: the bundle, menus, windows and texts; the profile, cookies, saved logins and the default browser setting stay, and an installed T-Agent Browser renames itself at the first start after the update
- **3.11.0** (2026-12-31): The app now updates itself: it builds a newer version from main without being asked, offers Restart to Update, and applies it when you quit; turn this off with Update automatically in Settings
- **3.12.0** (2026-12-31): Point at a folder of the bookmarks bar and its tree opens at once, with sub-folders opening beside it; no click needed
