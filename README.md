# T-Agent Browser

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
- `main/preload.js` — the strict preload of the UI window: exposes only `window.tagentBrowser.tabs`.
- `ui/` — the React + MUI 9 pages of the browser (`*-entry.jsx` are the entry points); `ui/dist/` is their committed build.
- `shared/` — modules the app shares with the T-Agent Chrome extension, and the page recorder (`recorder-page.js`).
- `mac/set-default-browser.swift` — the helper that asks macOS to make the app the default browser.
- `scripts/`, `lib/` — building the UI and the app, the signing certificate, the icon.
- `vendor/t-agent/` — copies of the t-agent files the UI build needs ([vendor/t-agent/README.md](vendor/t-agent/README.md)).
- `test/`, `spikes/`, `docs/design/` — tests, a reference experiment (not part of the app), the design ([DESIGN.md](DESIGN.md)).

## Install and run

Needs macOS and Node.js 24.

```sh
npm install                                 # the packages
node node_modules/electron/install.js       # the Electron binary, if it is not there yet
npm start
```

If Electron's release server cannot be reached behind a proxy, set `ELECTRON_GET_USE_PROXY=1` and a
`GLOBAL_AGENT_HTTPS_PROXY`/`GLOBAL_AGENT_HTTP_PROXY` pointing at it before these commands.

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
npm run build:browser-app                   # dist/T-Agent Browser.app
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

## Chrome extensions (item E.1)

Off by default. To turn it on, use Window > Extensions and press "Turn on", then restart (or write
`{"version":1,"extensions":{"enabled":true}}` into `browser-settings.json` in the profile folder). Then the same page installs an
extension from an unpacked folder or from a `.crx` / `.zip` file (copied into the profile's `Default/Extensions/`), and enables,
disables and removes it; the enabled ones load at every start and show a button in the toolbar (the popup opens under it).
Not done yet: installing from the Chrome Web Store, the React screen, private windows. The package signature of a `.crx` is not
verified. Details and limits: "Extension support status (item E.1)" in `docs/design/browser-app-extensions.md`. `main/extensions.js` is the Electron
part; `extension-store.js`, `crx.js`, `browser-settings.js` and `permissions.js` are pure and tested without Electron
(`test/browser-app-extensions.test.js`); `offscreen-preload.js` makes `chrome.offscreen` work for the clipboard.
`spikes/extensions/` is the reference code of the Bitwarden check, not part of the app.

## Relation to t-agent

This app was part of [t-agent](https://github.com/TorinMars/t-agent) (`apps/browser/`) and keeps that history. These stay in t-agent:

- the engine (server) side: pairing, the bridge, recordings, bookmarks sync, diagnostics;
- the Chrome extension;
- the canonical shared modules: `shared/` here is, for now, a copy of `lib/browser-shared` and of `extensions/chrome/page.js`
  (as `shared/recorder-page.js`);
- the service that rebuilds the installed app after an update.

t-agent still has its own copy of the app. Removing `apps/browser` from t-agent and making t-agent use this repository is a later, separate job.
