# T-Agent Browser: installing and updating

> Part of the T-Agent Browser design. The index of all parts is [DESIGN.md](../../DESIGN.md).
>
> Code: `scripts/build-browser-app.js` (build and install), `main/updater.js` ("Check for Updates…"), `lib/browser-app-source.js` (the hash and the
> lists the build uses). Tests: `test/browser-app-build.test.js`, `test/browser-app-updater.test.js`.

A Mac gets the app by hand from a checkout of this repository; the commands are in [README.md](../../README.md) ("Install on a Mac"). It updates it
from the app's menu (below) or by hand ("Update" there). The app looks for a new version of itself only when the person asks. (Extensions from the Chrome Web Store
are updated by the app; that is separate, see [browser-app-extensions.md](browser-app-extensions.md).)

## The install step

- `npm run build:browser-app -- --install` builds `dist/T-Agent Browser.app` (see "Packaging status (item 1.7)" in
  [browser-app.md](browser-app.md)) and installs it into `~/Applications`, or into `--install-dir <folder>` or `TA_BROWSER_APP_INSTALL_DIR`.
- What is at the destination is replaced only when it is this app (bundle id `local.t-agent.browser`). The new bundle is copied next to it with
  `ditto` and renamed into place.
- **The app should be closed.** `--install` does not check this. An Electron app keeps loading files from its bundle, so quit it first.
- **Signature.** Saved passwords and cookies are tied to it. A Mac that made the local certificate (`scripts/browser-app-cert.js`) signs every
  build with it. `--install` does not compare the signature of the installed app with that of the new one ("Check for Updates…" does).

## Updating from the app

"Check for Updates…" is in the application menu after About (the owner's request, 2026-12-28). Native dialogs only.

- **Its own checkout.** `~/Library/Application Support/T-Agent Browser Updater/source`, a shallow clone of the public repository made on first use;
  every check fetches `origin/main` and compares its `package.json` version with the running app's. The person's checkout is not used.
- **Tools.** An app started from the Finder has a minimal PATH and no proxy variables, so both are read from the login shell (`$SHELL -ilc`); the
  other variables of the shell are dropped and none is logged. With a proxy, `ELECTRON_GET_USE_PROXY` and the `GLOBAL_AGENT_*` variables are set for
  the Electron download. Node.js 24 or newer is taken from that PATH, `~/.nvm/versions/node`, Homebrew or `/usr/local`. A missing git or Node.js gives
  a dialog that says what to install. A proxy set only in macOS System Settings is not read.
- **Build.** `npm ci --include=dev`, then `scripts/build-browser-app.js` without `--install` (it builds into the checkout's `dist/` and runs its
  self-test), while the browser stays usable: the menu item is off ("Updating…") and the Dock icon shows progress. One update at a time. Quitting
  ends a running build. A failure names the step and the log (`update.log` in the updater folder, the one before it `update.log.previous`), and the
  installed app is not touched.
- **Signature.** When the running app is signed with "T-Agent Browser Local Signing" and the new build would be ad hoc (no such identity, checked
  before the build; or the built bundle is not signed with it, checked after), the update stops and says why.
- **Restart.** "Later" keeps the built version until the app quits: the next check offers it without building again. "Restart and Update" copies
  the new bundle next to the running one, wherever that is (a folder that cannot be written fails here, with the app still open), starts a detached
  `/bin/sh` helper and quits. The helper waits for the app to exit (120 s, else it removes the copy and changes nothing), renames the old bundle
  aside, renames the new one into its place, restores the old one if that fails, removes the old one and opens the app.
- **From a checkout** (`npm start`) the item says that updating works only in the installed app.

The new version's build script runs on this Mac with the person's rights, as with the update by hand: the app trusts `main` of its repository.

## Source hash

Every build writes `TAgentBrowserSourceHash` into the bundle's `Info.plist`: SHA-256 over every file of the repository that goes into the package
(all but `PACKAGE_IGNORE` and `node_modules`; `package-lock.json` stands for the dependencies and the Electron version), the helper's source in
`mac`, `scripts/build-browser-app.js`, `scripts/browser-app/`, `scripts/browser-app-cert.js`, `lib/swift-toolchain.js` and
`lib/browser-app-source.js` itself. Nothing reads it back. It tells which source an installed app is from: compare it with
`browserAppSourceHash()` of `lib/browser-app-source.js` over a checkout.

## What was removed

Until v3.0.1 the app had a side of an automatic rebuild that t-agent ran after its own updates: a dialog "Restart to update", its menu item and
toolbar button, two files in `~/Library/Application Support/T-Agent Browser Updates/`, and build options that installed in separate steps. It was
removed with the decision of 2026-12-25. That folder, when a Mac has it, is no longer read or written.
