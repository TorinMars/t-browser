# Copies from t-agent

These files belong to [t-agent](https://github.com/TorinMars/t-agent). The build of this app's UI needs them, so they are copied here, each
under its path in t-agent.

Taken from t-agent commit `2472d27cdf1c686158b8f3cb2c49b2926c17e565`.

Do not edit them here. The same holds for `shared/`, which is a copy of `lib/browser-shared` and of `extensions/chrome/page.js`. With a t-agent
checkout in `T_AGENT_DIR` (or `-- --from <dir>`), from the repository root:

- `npm run check:t-agent` changes nothing and fails when a copy is out of date;
- `npm run sync:t-agent` writes the copies and the commit above. When a vendor file changed, run `npm run build:browser-ui` after it.

The list of copies is in `scripts/sync-from-t-agent.js`.

| Files | Used by |
|---|---|
| `scripts/h5-shell/Icons.jsx`, `PageTheme.jsx`, `theme.mjs`, `motion.mjs` | the React pages in `ui/` |
| `public/js/local-keys.js`, `i18n.js`, `i18n-zh-ui.js` | `ui/dist/i18n.js`, joined by `scripts/build-browser-ui.js` |

The dictionary copy, `i18n-zh-ui.js`, holds the Chinese of t-agent's strings. The entries of this app's own strings are in `i18n/zh.js`.
