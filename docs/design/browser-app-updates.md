# T-Agent Browser: installing and updating

> Part of the T-Agent Browser design. The index of all parts is [DESIGN.md](../../DESIGN.md).
>
> Code: `scripts/build-browser-app.js` (build and install), `lib/browser-app-source.js` (the hash and the lists the build uses). Tests:
> `test/browser-app-build.test.js`.

A Mac gets and updates the app by hand from a checkout of this repository; the commands are in [README.md](../../README.md) ("Install on a Mac",
"Update"). Nothing updates an installed app by itself, and the app does not look for a new version of itself. (Extensions from the Chrome Web Store
are updated by the app; that is separate, see [browser-app-extensions.md](browser-app-extensions.md).)

## The install step

- `npm run build:browser-app -- --install` builds `dist/T-Agent Browser.app` (see "Packaging status (item 1.7)" in
  [browser-app.md](browser-app.md)) and installs it into `~/Applications`, or into `--install-dir <folder>` or `TA_BROWSER_APP_INSTALL_DIR`.
- What is at the destination is replaced only when it is this app (bundle id `local.t-agent.browser`). The new bundle is copied next to it with
  `ditto` and renamed into place.
- **The app should be closed.** The install does not check this. An Electron app keeps loading files from its bundle, so quit it first.
- **Signature.** Saved passwords and cookies are tied to it. A Mac that made the local certificate (`scripts/browser-app-cert.js`) signs every
  build with it. The install does not compare the signature of the installed app with that of the new one.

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
