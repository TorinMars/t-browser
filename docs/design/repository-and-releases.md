# T-Agent Browser: repository and releases

> Part of the T-Agent Browser design. The index of all parts is [DESIGN.md](../../DESIGN.md).

The app lives in its own repository (decided by the owner on 2026-12-24). This repository alone builds, installs and updates it (2026-12-25):
a Mac installs from a checkout, with the commands in [README.md](../../README.md), and updates from the app's menu or by hand
([browser-app-updates.md](browser-app-updates.md)).

## The two repositories

| | t-agent | t-browser |
|---|---|---|
| GitHub | `TorinMars/t-agent` (public) | `TorinMars/t-browser` (public, this repository) |
| Owns | the engine (server, routes, services), the Chrome extension, the shared modules `lib/browser-shared/`, the recorder `extensions/chrome/page.js`, the page's icons, theme and Chinese dictionary | the app "T-Agent Browser": `main/`, `ui/`, `mac/`, its build scripts, tests and design documents |
| Holds copies of the other's files | the few files of this repository its server loads (`lib/browser-app-contract/`) | `shared/`, `vendor/t-agent/` |

The app is edited only here. t-agent only uses a paired app, as it uses a paired Chrome extension: it has no copy of the app's source and does not
build, install or update it.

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
- a GitHub Release `vX.Y.Z` with the note. No files are attached.

v3.0.0 and v3.0.1 also carry a source archive and a pin file (`t-browser-X.Y.Z-src.tar.gz`, `t-browser-X.Y.Z.pin.json`), from an earlier plan in
which t-agent would have built the app from a pinned release. That plan was dropped; the two releases stay as they are.

### How to release

```sh
npm run release -- <X.Y.Z | patch | minor | major> "<note>" --dry-run   # everything local, in a temporary folder
npm run release -- <X.Y.Z | patch | minor | major> "<note>"
```

`scripts/release.js` refuses unless the tree is clean, the branch is `main` and equal to `origin/main`, the version is greater than the current one,
the tag and the GitHub release do not exist, and `ui/dist/` is fresh and `npm test` passes. It needs `gh` signed in with write access.
`--skip-tests` works only with `--dry-run`.

It then commits and tags, pushes the commit and the tag together (`git push --atomic`, never forced) and creates the GitHub Release. When a step
before the push fails, it takes its own commit and tag back. When the GitHub Release fails after the push, finish with:

```sh
npm run release -- --publish-only X.Y.Z
```

The tests of the script are `test/browser-app-release.test.js`.

`npm test` does not start the app. Run `npm run test:electron` before a release as well.

## Follow-ups

- The app's UI bundles t-agent's whole Chinese dictionary (`public/js/i18n-zh-ui.js`), so most t-agent releases make the copy and `ui/dist/i18n.js`
  out of date. The app should get its own dictionary with only its texts.
- CI here has no t-agent checkout, so the cases that pair the app with the server (`T_AGENT_DIR`) run only by hand.
