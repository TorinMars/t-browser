# Copies from t-agent

These files belong to [t-agent](https://github.com/TorinMars/t-agent). The build of this app's UI needs them, so they are copied here, each
under its path in t-agent.

Taken from t-agent commit `5366597bf2e3973811d5e717260d2b71d4d810f8`.

Do not edit them here. To update them, copy the files again from t-agent, change the commit above, and run `npm run build:browser-ui`.

| Files | Used by |
|---|---|
| `scripts/h5-shell/Icons.jsx`, `PageTheme.jsx`, `theme.mjs`, `motion.mjs` | the React pages in `ui/` |
| `public/js/local-keys.js`, `i18n.js`, `i18n-zh-ui.js` | `ui/dist/i18n.js`, joined by `scripts/build-browser-ui.js` |
