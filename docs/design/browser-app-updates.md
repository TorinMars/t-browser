# T-Browser: installing and updating

> Part of the T-Browser design. The index of all parts is [DESIGN.md](../../DESIGN.md).
>
> Code: `scripts/build-browser-app.js` (build and install), `main/updater.js` (updating, by itself and with "Check for Updates…"),
> `main/update-host.js` (the toolbar button), `lib/browser-app-source.js` (the hash and the lists the build uses). Tests: `test/browser-app-build.test.js`, `test/browser-app-updater.test.js`.

A Mac gets the app by hand from a checkout of this repository; the commands are in [README.md](../../README.md) ("Install on a Mac"). It updates it
from the app (below) or by hand ("Update" there). (Extensions from the Chrome Web Store are updated by the app too; that is separate, see
[browser-app-extensions.md](browser-app-extensions.md).)

**The installed app builds new code from `main` without a press** (the owner's request, 2026-12-31), unless "Update automatically" in Settings is
off.

## The install step

- `npm run build:browser-app -- --install` builds `dist/T-Browser.app` (see "Packaging status (item 1.7)" in
  [browser-app.md](browser-app.md)) and installs it into `~/Applications`, or into `--install-dir <folder>` or `TA_BROWSER_APP_INSTALL_DIR`.
- What is at the destination is replaced only when it is this app (bundle id `local.t-agent.browser`). The new bundle is copied next to it with
  `ditto` and renamed into place.
- **The app should be closed.** `--install` does not check this. An Electron app keeps loading files from its bundle, so quit it first.
- **Signature.** Saved passwords and cookies are tied to it. A Mac that made the local certificate (`scripts/browser-app-cert.js`) signs every
  build with it. `--install` does not compare the signature of the installed app with that of the new one ("Check for Updates…" does).

## Updating by itself

On by default: the switch "Update automatically" in Settings, General (`updates.automatic` of `browser-settings.json`).

- **When.** 3 minutes after the start, then every 4 hours. Only in the installed app: never from a checkout, in a self-test, headless or with
  `TAGENT_BROWSER_USER_DATA`.
- **The build.** When `main` has a newer version it is built as below, at a lower priority (`nice -n 15`), with no dialog, no Dock progress and
  no change to the running app. The menu item says "Checking for Updates…" or "Updating…" and is off meanwhile. One update at a time.
- **Waiting.** The built bundle is moved to `<updater folder>/ready/`, so a later build does not touch it, and it is found again after a start.
  The toolbar of every window has the button "Restart to Update", and the application menu the item of that name.
- **Restart to Update** works as "Restart and Update" below: the new bundle goes into place and the app opens again.
- **Quit.** When the app quits while a version waits, a detached `/bin/sh` helper waits for the process to end, copies the waiting bundle next to
  the installed one, checks its signature, renames it into place and opens nothing, so the next open is the new version. When the app is open again
  before that, the helper changes nothing and the version waits for the next quit. A failure restores the old bundle and is written to the log.
- **Signature.** The same rule as below, checked before the build, after it, on "Restart to Update" and by the quit helper. A version that fails it
  is never applied.
- **Failures are quiet:** they go to `update.log` only. One version is built at most 3 times, a day or more apart (`attempts.json` in the updater
  folder), also when it was built and could not be put in place; a build that a quit ends does not count. "Check for Updates…" has no such limit.
  Without git or Node.js 24 the automatic check does nothing, and it does not run the `git` of a Mac without the command line tools (that would
  make macOS ask to install them).
- **Off:** nothing is checked, offered or applied by itself; "Check for Updates…" works as below, and a version kept with "Later" is applied only
  from there.

## Check for Updates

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
- **Restart.** "Later" keeps the built version in `ready/`: the next check offers it without building again, and with "Update automatically" on it
  also shows as "Restart to Update" and is applied when the app quits. "Restart and Update" copies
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

## The name

The app was named "T-Agent Browser" until 3.9.5 and is "T-Browser" since. What the person sees uses the new name: `T-Browser.app`, its executable, the menus and the texts. What holds their data or their trust keeps the old one (`main/app-name.js`):

- `productName` and `name` in `package.json`, so `app.getName()`: the profile folder `~/Library/Application Support/T-Agent Browser` and the keychain item "T-Agent Browser Safe Storage", which encrypts cookies and saved logins. The self-test of every built app fails when the name differs.
- The bundle id `local.t-agent.browser` (the default browser role and macOS permissions), the certificate "T-Agent Browser Local Signing" (the keychain's trust in the app), the updater's folder `T-Agent Browser Updater`, the schemes `tagent-browser://` and `t-agent-browser://app`, the session partition and the `TAGENT_BROWSER_*` variables.

Updating from 3.9.5 or older:

1. The old updater runs the new `scripts/build-browser-app.js` without `--for-updater` and looks for `dist/T-Agent Browser.app`. In the updater's checkout such a run writes the new app under that file name.
2. The old helper puts it in the place of the installed `T-Agent Browser.app` and opens it.
3. At this first start the app renames its bundle to `T-Browser.app` through a detached helper and starts again (`main/rename-bundle.js`). It tries once for each version; where the folder cannot be written, or something else already has the new name, the app goes on under the old file name.

`npm run build:browser-app -- --install` puts `T-Browser.app` in place, checks its signature and then removes `T-Agent Browser.app` from the same folder when it is this app.
