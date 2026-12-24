# T-Agent Browser: repository and releases

> Part of the T-Agent Browser design. The index of all parts is [DESIGN.md](../../DESIGN.md).

Decided by the owner on 2026-12-24: the app lives in its own repository, and t-agent will take it from a pinned release.

## The two repositories

| | t-agent | t-browser |
|---|---|---|
| GitHub | `TorinMars/t-agent` (public) | `TorinMars/t-browser` (public, this repository) |
| Owns | the engine (server, routes, services), the Chrome extension, the shared modules `lib/browser-shared/`, the recorder `extensions/chrome/page.js`, the page's icons, theme and Chinese dictionary | the app "T-Agent Browser": `main/`, `ui/`, `mac/`, its build scripts, tests and design documents |
| Holds copies of the other's files | (step 2) `lib/browser-app-contract/` | `shared/`, `vendor/t-agent/` |

The app is edited only here. `apps/browser/` in t-agent is frozen until it is removed (step 5).

## The copies from t-agent

`shared/` and `vendor/t-agent/` are copies of files that t-agent owns. They are not edited here. `npm run check:t-agent` compares them with a
t-agent checkout and `npm run sync:t-agent` copies them again and records the commit ([vendor/t-agent/README.md](../../vendor/t-agent/README.md)).
When a file under `vendor/` changed, `ui/dist/` is built again. Sync before a release.

## A release

The app has its own version line, starting at `3.0.0` (above every t-agent number, so the version the app shows never goes backward). It is
`version` in `package.json`. A release `X.Y.Z` is:

- a commit on `main` that sets `version` in `package.json` and `package-lock.json` and adds one line to "Recent versions", the last section of
  [DESIGN.md](../../DESIGN.md), with the message `<the main change> in vX.Y.Z`;
- the annotated tag `vX.Y.Z` on that commit;
- a GitHub Release `vX.Y.Z` with two assets, uploaded once and never replaced:
  - `t-browser-X.Y.Z-src.tar.gz`: `git archive --format=tar.gz --prefix=t-browser-X.Y.Z/ vX.Y.Z`, the whole tree of the tag under one folder;
  - `t-browser-X.Y.Z.pin.json`: the pin.

An asset is downloaded, without signing in, from `https://github.com/TorinMars/t-browser/releases/download/vX.Y.Z/<name>`.

### The pin

```json
{
  "repository": "TorinMars/t-browser",
  "version": "3.0.0",
  "tag": "v3.0.0",
  "commit": "<40 hex>",
  "asset": "t-browser-3.0.0-src.tar.gz",
  "size": 1234567,
  "sha256": "<64 hex of the archive file>",
  "source_hash": "<64 hex: browserAppSourceHash of the unpacked archive>"
}
```

`source_hash` is `browserAppSourceHash({ root })` of `lib/browser-app-source.js` over the unpacked archive. It equals the value over a clean
checkout of the tag, and it is what the build writes into the bundle's `Info.plist` (`TAgentBrowserSourceHash`). So an engine can tell from the pin
alone whether the installed app is current, without downloading anything.

Trust: the pin will be committed in t-agent, which the engine already trusts. The archive is accepted only when its SHA-256 equals the pin's. The
archive's own code (its build script) then runs on the engine, as `apps/browser`'s does today. The pin is changed by hand, as a reviewed change
in t-agent.

### How to release

```sh
npm run release -- <X.Y.Z | patch | minor | major> "<note>" --dry-run   # everything local, in a temporary folder
npm run release -- <X.Y.Z | patch | minor | major> "<note>"
```

`scripts/release.js` refuses unless the tree is clean, the branch is `main` and equal to `origin/main`, the version is greater than the current one,
the tag and the GitHub release do not exist, and `ui/dist/` is fresh and `npm test` passes. It needs `gh` signed in with write access.
`--skip-tests` works only with `--dry-run`.

It then commits and tags, makes the archive, checks that the unpacked archive has the source hash of the checkout, and only then pushes the commit
and the tag together (`git push --atomic`, never forced). After that it creates the GitHub Release, downloads the archive from its public address,
checks its SHA-256 against the pin and prints the pin. When a step before the push fails, it takes its own commit and tag back. When a step after
the push fails, finish with:

```sh
npm run release -- --publish-only X.Y.Z
```

It makes the archive and pin again from the tag, adds what the release does not have yet and checks the download. It never replaces an asset.
The tests of the script are `test/browser-app-release.test.js`.

`npm test` does not start the app. Run `npm run test:electron` before a release as well.

## Phase 2: t-agent stops carrying the app

t-agent keeps one small pin file that names a release here. Each Mac engine gets that release's source archive into its data folder, checks it, and
builds and installs the app from there, as `services/browser-app-autobuild.js` does today from `apps/browser`. Rejected: a git submodule (t-agent's
updater never runs `git submodule`, and archive installs carry no submodule content) and an npm dependency by git URL (every server update would
need GitHub).

Each step leaves `main` of both repositories working. Phase 1, the copy of the app with its history into this repository, is done.

| Step | Where | What | State on 2026-12-24 |
|---|---|---|---|
| 1 | t-browser | The release script, `lib/swift-toolchain.js` among the build inputs, the copies brought up to date, the release `v3.0.0` | done |
| 2 | t-agent | The server stops loading files from `apps/browser`: the four it needs (`bookmarks.js`, `tab-model.js`, `search-engines.js`, `diag-scrub.js`) are copied into `lib/browser-app-contract/`, with a script that keeps them equal | planned, not yet in t-agent's `main` |
| 3 | t-agent | A service that downloads a pinned archive, checks size and SHA-256 and unpacks it, and a route on the main engine that serves it to linked engines without GitHub. Shipped, not used yet | planned, not yet in t-agent's `main` |
| 4 | t-agent | The switch: the pin file is added and the automatic rebuild builds from the pinned source. Tried on one Mac first | waits for the owner |
| 5 | t-agent | `apps/browser`, its build scripts and its tests are removed, after every engine runs step 4 | waits for the owner |
| 6 | both | The routine: a pin change in t-agent runs the server-and-app tests against the pinned source; t-browser checks on a schedule whether its copies are behind | not started |

Until step 4, nothing changes in how an engine builds or installs the app: it still comes from `apps/browser`.

## Follow-ups

- The app's UI bundles t-agent's whole Chinese dictionary (`public/js/i18n-zh-ui.js`), so most t-agent releases make the copy and `ui/dist/i18n.js`
  out of date. The app should get its own dictionary with only its texts.
- `test/browser-error-hints.test.js` in t-agent reads `apps/browser/main/bridge-commands.js`; step 5 replaces that with a generated list of the
  app's error codes.
- CI here has no t-agent checkout, so the cases that pair the app with the server (`T_AGENT_DIR`) run only by hand.
