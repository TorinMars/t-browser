# AGENTS.md

## Working conventions

- Install: `npm install`, then `node node_modules/electron/install.js` if the Electron binary is missing.
- Test: `npm test` (no Electron binary needed), `npm run test:electron` (starts the real app). CI runs both on macOS.
- The two UI page tests in `npm test` need Playwright's Chromium (`npx playwright install chromium`) and are skipped without it.
- Cases that need a t-agent checkout use `T_AGENT_DIR` and are skipped without it, also in CI.
- Build: `npm run build:browser-ui` after a change in `ui/` (commit `ui/dist/`), `npm run build:browser-app` for the Mac app.
- Never start the app on a real profile in a test: set `TAGENT_BROWSER_USER_DATA` to a temporary folder (`test/browser-app-profile-guard.test.js` checks the starts of Electron).
- `shared/` and `vendor/t-agent/` are copies of files that t-agent owns. Do not edit them by hand: change t-agent, then `npm run sync:t-agent` (`npm run check:t-agent` only compares).
- Chinese text for a new UI string goes in `i18n/zh.js` (the English text is the key), followed by `npm run build:browser-ui`.
- The app is T-Browser. The old name "T-Agent Browser" stays where it holds the person's data or trust (`main/app-name.js`): never change `productName`, the bundle id or the certificate name.
- There is one branch, `main`.
- Release from a clean `main`: `npm run release -- <X.Y.Z|patch|minor|major> "<note>"`, with `--dry-run` first (docs/design/repository-and-releases.md).
- Write code, comments and documents in English. Commit messages are plain English sentences.
