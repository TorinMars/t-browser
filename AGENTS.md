# AGENTS.md

## Working conventions

- Install: `npm install`, then `node node_modules/electron/install.js` if the Electron binary is missing.
- Test: `npm test` (no Electron binary needed), `npm run test:electron` (starts the real app). Cases that need a t-agent checkout use `T_AGENT_DIR`.
- Build: `npm run build:browser-ui` after a change in `ui/` (commit `ui/dist/`), `npm run build:browser-app` for the Mac app.
- Never start the app on a real profile in a test: set `TAGENT_BROWSER_USER_DATA` to a temporary folder.
- `shared/` and `vendor/t-agent/` are copies of files that t-agent owns.
- Write code, comments, commit messages and documents in English.
