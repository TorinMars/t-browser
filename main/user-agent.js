'use strict';
// The user agent pages see: Electron's default without the app's own token and without `Electron/<version>`, so it reads as Chrome of the
// same Chromium version. Some sites refuse, or serve a reduced page to, a browser they do not know. No Electron import here
// (test/browser-app-user-agent.test.js). "User agent" in docs/design/browser-app-shell.md.

// Electron puts the app's token (the product name may hold spaces) between "(KHTML, like Gecko)" and "Chrome/<version>".
const APP_TOKEN = /(\(KHTML, like Gecko\) ).*?(?=Chrome\/)/;
const ELECTRON_TOKEN = /\s*\bElectron\/\S+/g;

// Everything else stays in place and in order. A string without these tokens comes back as it is.
function chromeUserAgent(defaultUserAgent) {
  return String(defaultUserAgent ?? '').replace(APP_TOKEN, '$1').replace(ELECTRON_TOKEN, '');
}

module.exports = { chromeUserAgent };
