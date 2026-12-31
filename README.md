# T-Browser

[![CI](https://github.com/TorinMars/t-browser/actions/workflows/ci.yml/badge.svg)](https://github.com/TorinMars/t-browser/actions/workflows/ci.yml)

An independent macOS browser, one per engine (a computer that runs T-Agent), built with Electron. It is the person's browser on that computer, and the
agent sessions of that engine can drive it with the same tabs. The design is indexed in [DESIGN.md](DESIGN.md).

## What is here

- `main/index.js` — the Electron entry point: the persistent profile partition, denied permission
  requests, the app's own window-all-closed/activate lifecycle.
- `main/window.js` — one `BrowserWindow` whose own page is the browser's UI (the React page
  of `ui/`), wired to the tabs through IPC (`main/ipc-surface.js`).
- `main/tabs.js` — tab creation, sizing and stacking (`WebContentsView`), the `window.open` policy,
  navigation events.
- `main/tab-model.js` — the pure logic (no Electron import): the tab list and ordering, the address
  field's rules (a phrase searches, a host becomes a URL), the window-open decision. Tested by
  `test/browser-app-tab-model.test.js` in this repository.
- `main/window.js` also is the window manager since item 1.2: several windows, moving a tab between them, the closed-tab stack
  and the session file.
- `main/session-restore.js` — the pure logic of the closed-tab stack and `session.json` (no Electron import), tested by
  `test/browser-app-tabs.test.js`.
- `main/ipc-surface.js` — the IPC channel and event names shared by `main/window.js` and
  `main/preload.js`.
- `main/menu.js` — the Mac menu bar: the template as plain data, the dispatcher that runs each action on
  the focused window, and the thin Electron part that installs it. `main/zoom-store.js` — the per-site
  zoom file (pure, injected file system). `main/page-actions.js` — the Electron wiring for find, zoom
  on navigation and the page IPC. Tested by `test/browser-app-menu.test.js`.
- `main/updater.js` — updating, by itself and with "Check for Updates…": the app builds the newest version in a checkout of its own and replaces
  itself (see "Update"); `main/update-host.js` — the toolbar's "Restart to Update".
- `main/preload.js` — the strict preload of the UI window: exposes only `window.tagentBrowser.tabs`.
- `ui/` — the React + MUI 9 pages of the browser (`*-entry.jsx` are the entry points); `ui/dist/` is their committed build.
- `shared/` — modules the app shares with the T-Agent Chrome extension, and the page recorder (`recorder-page.js`).
- `mac/set-default-browser.swift` — the helper that asks macOS to make the app the default browser.
- `scripts/`, `lib/` — building the UI and the app, the signing certificate, the icon.
- `vendor/t-agent/` — copies of the t-agent files the UI build needs ([vendor/t-agent/README.md](vendor/t-agent/README.md)).
- `test/`, `spikes/`, `docs/design/` — tests, a reference experiment (not part of the app), the design ([DESIGN.md](DESIGN.md)).

## Install on a Mac

The app is built on the Mac that runs it, from a checkout of this repository. Needs macOS, git and Node.js 24. With the Xcode command line tools
(`xcode-select --install`) the build also makes the helper that sets the default browser.

```sh
git clone https://github.com/TorinMars/t-browser.git
cd t-browser
npm ci
npm run build:browser-app -- --install
```

This builds `dist/T-Browser.app` for the Mac's own architecture, runs its self-test and copies it to `~/Applications/T-Browser.app`.
The first build downloads Electron from GitHub. `-- --install --install-dir <folder>` installs into another folder.

**Signing.** Saved passwords and cookies are tied to the app's signature. Run `node scripts/browser-app-cert.js --create` once, before the first
install, to make the local certificate "T-Agent Browser Local Signing"; every later build signs with it. Without it the build signs ad hoc. The
first line of the build says which of the two it does.

## Update

**The installed app updates itself: it builds new code from `main` of this repository on your Mac without being asked.** It looks a few minutes after
the start and then every few hours, builds a newer version in the background, and then shows **Restart to Update** in the toolbar and the menu. If
you just quit, the new version is put in place and the next open runs it. To stop this, turn off **Update automatically** in Settings.

You can also choose **T-Browser > Check for Updates…**. When there is a newer version, "Update" builds it on the Mac while you go on browsing, and
"Restart and Update" puts it in the place of the running app and opens it again. It needs git and Node.js 24 or
newer (found on the PATH of your login shell, in nvm, Homebrew or `/usr/local`), and uses the proxy variables of your login shell. The app keeps its
own checkout and the log in `~/Library/Application Support/T-Agent Browser Updater/`; your checkout is not touched. Details:
[docs/design/browser-app-updates.md](docs/design/browser-app-updates.md).

By hand, which is also needed once to get a version that has the menu item: quit T-Browser first (the install does not check whether it runs,
and a running app must not have its files replaced), then, in the checkout:

```sh
git pull && npm ci && npm run build:browser-app -- --install
```

After an update the tabs come back according to "On startup" in Settings.

## Run from the checkout

```sh
npm ci                                      # the packages
node node_modules/electron/install.js       # the Electron binary, if it is not there yet
npm start
```

If Electron's release server cannot be reached behind a proxy, set `ELECTRON_GET_USE_PROXY=1` and a
`GLOBAL_AGENT_HTTPS_PROXY`/`GLOBAL_AGENT_HTTP_PROXY` pointing at it before these commands and the build.

## Environment variables

All optional.

- `TAGENT_BROWSER_USER_DATA` — the profile folder (default: `~/Library/Application Support/T-Agent Browser`). Point it at a temporary folder for a
  throwaway run.
- `TAGENT_BROWSER_START_URL` — the URL of the first tab (default: a blank page).
- `TAGENT_BROWSER_HEADLESS=1` — show no window and no Dock icon (used by the tests).
- `TAGENT_BROWSER_EXTENSION_PICK` — only with `TAGENT_BROWSER_HEADLESS=1`: the path that "Load unpacked..." / "Install from file..." use instead of
  opening a dialog (the tests set it).
- `TAGENT_HOME`, `T_AGENT_DATA_DIR` — the data folder of the engine to pair with (default `~/.tagent`; the order is in `main/pairing.js`).

## Build

```sh
npm run build:browser-ui                    # ui/dist/ from the sources in ui/
node scripts/build-browser-ui.js --check    # fails when ui/dist/ is stale
npm run build:browser-app                   # dist/T-Browser.app
npm run build:browser-app -- --install      # ... and copy it to ~/Applications
```

`ui/dist/` is committed, so the app runs without a build step. The app's version is `version` in `package.json`. The build signs with the local
certificate "T-Agent Browser Local Signing" when the login keychain has it (made once with `node scripts/browser-app-cert.js --create`), ad hoc
otherwise, and runs the built app's `--self-test` (headless, scratch profile). See "Packaging status (item 1.7)" in `docs/design/browser-app.md`.

## Tests

There are three groups.

```sh
npm test                          # unit and logic tests; needs no Electron binary
npx playwright install chromium   # once, for the two UI page tests
npm run test:electron             # starts the real app and does one real build; macOS only
```

- `npm test` sets `TA_SKIP_ELECTRON_BROWSER=1`, which skips the cases that start the app.
- The two UI page tests (`test/browser-app-ui-browser.test.js`, `test/browser-app-pages-browser.test.js`) open the pages of `ui/dist/` in
  Playwright's Chromium, with a stand-in for the app. They are part of `npm test` and are skipped when Chromium is not installed.
- `npm run test:electron` runs the app headless with temporary profiles. It needs the Electron binary (see "Install and run").
- `T_AGENT_DIR=<checkout of t-agent, with its packages installed>` also runs the cases that need t-agent: they pair the app with its server
  modules and compare the copies (below). They are skipped without it. Such a run loads server code: use temporary `HOME`, `CLAUDE_CONFIG_DIR`
  and `CODEX_HOME` folders.
- `TA_TEST_SYSTEM_CLIPBOARD=1` also runs the cases that write the system clipboard; only on a computer nobody uses.

[CI](.github/workflows/ci.yml) runs `npm test` (with Chromium, after checking that `ui/dist/` is fresh) and `npm run test:electron` on macOS
runners, for pushes to `main` and for pull requests. It has no t-agent checkout, so the `T_AGENT_DIR` cases are skipped there.

## Copies from t-agent

`shared/` and `vendor/t-agent/` are copies of files that [t-agent](https://github.com/TorinMars/t-agent) owns. Do not edit them here. After one
of these files changes in t-agent, run these here, with `<checkout>` as a t-agent checkout:

```sh
T_AGENT_DIR=<checkout> npm run check:t-agent   # changes nothing; fails when a copy is out of date
T_AGENT_DIR=<checkout> npm run sync:t-agent    # copies them again and records the t-agent commit
```

`npm run sync:t-agent -- --from <checkout>` does the same. Use a checkout with no uncommitted changes to these files. When a file under
`vendor/` changed, also run `npm run build:browser-ui` and commit `ui/dist/`. The list of copies is in `scripts/sync-from-t-agent.js`.

## Chrome extensions

Off by default. To turn it on, open Window > Extensions, flip the "Extension support" switch and restart the browser (or write
`{"version":1,"extensions":{"enabled":true}}` into `browser-settings.json` in the profile folder). On a Chrome Web Store page, the toolbar button
"Turn on extensions to add" also turns it on and restarts the browser.

What can be installed from where:

- **The Chrome Web Store.** Open a detail page of an extension (the Extensions page has "Get extensions") and press "Add to browser" in the toolbar;
  the store page's own button is not used. A window of the browser shows the name, version and requested access, and nothing is written before "Add extension".
  Installed store extensions are checked for updates after the start and then about every 6 hours ("Update now" checks at once). An update that asks
  for more access waits for approval. Themes and Chrome apps are refused.
- **A `.crx` / `.zip` file or an unpacked folder.** "Install from file" and "Load unpacked" on the Extensions page. The files are copied into the
  profile's `Default/Extensions/`. Install again to update.

The Extensions page also enables, disables and removes extensions. The enabled ones load at every start and show a button in the toolbar.

What is verified: a package from the store is checked as Chromium does it (every signature proof of the CRX3 header, a developer key that gives the
requested id, and Google's publisher proof); any failure installs nothing. A package from a file or folder is **not** verified, so it is only as
trustworthy as where it came from, and it does not get its Chrome Web Store id.

Known limits:

- Extensions do not run in private windows.
- Optional permissions are granted without asking, and the context-menu entries and keyboard shortcuts of extensions are not there.
- Some `chrome.*` APIs are missing (among them `sidePanel`, `declarativeNetRequest`, `identity`, `history` and `bookmarks`), and there is no
  native messaging, so an extension cannot talk to a desktop app.
- With Bitwarden, install and popup were checked; sign-in, fill, save and passkeys were not.

Details: "Extension support status" and "Chrome Web Store install and updates" in
[docs/design/browser-app-extensions.md](docs/design/browser-app-extensions.md). Files in `main/`: `extensions.js` (the Electron part),
`extension-store.js`, `crx.js`, `webstore.js`, `crx-verify.js`, `extension-access.js`, `browser-settings.js`, `permissions.js`, `extension-popup.js`,
`confirm-window.js` and the `extension-*-preload.js` / `offscreen-preload.js` preloads; the pages are `ui/Extensions.jsx` and `ui/Confirm.jsx`.
Tests: `test/browser-app-extensions.test.js`, `test/browser-app-webstore*.test.js`, `test/browser-app-extension-api-electron.test.js`.
`spikes/extensions/` is the reference code of the Bitwarden check, not part of the app.

## Relation to t-agent

The app came from [t-agent](https://github.com/TorinMars/t-agent) (`apps/browser/`) and keeps that history. t-agent does not hold the app's
source, and does not build, install or update it.

The app pairs with a T-Agent server and uses it: the agent sessions of that engine drive the browser, and recordings, bookmarks sync and
diagnostics go through it. These are t-agent's:

- the engine (server) side: pairing, the bridge, recordings, bookmarks sync, diagnostics;
- the Chrome extension;
- the canonical shared modules: `shared/` here is a copy of `lib/browser-shared` and of `extensions/chrome/page.js`
  (as `shared/recorder-page.js`).

The copies are kept current as "Copies from t-agent" says.

The app has its own version line from `3.0.0`; each version is a tag and a GitHub Release
([docs/design/repository-and-releases.md](docs/design/repository-and-releases.md)).
