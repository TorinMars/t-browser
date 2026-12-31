'use strict';
// The two names of the app ("The name" in docs/design/browser-app-updates.md). No Electron import here: the build scripts require this file too.
//
// APP_NAME is what the person sees: the bundle, its executable, the menus and the texts.
const APP_NAME = 'T-Browser';
// DATA_NAME is the name the app had until 3.9.5. It stays wherever it holds the person's data or trust: productName of package.json, which is
// app.getName() and with it the profile folder ~/Library/Application Support/T-Agent Browser and the keychain item "T-Agent Browser Safe
// Storage" that encrypts cookies and saved logins, and the updater's folder. Changing it would lose them.
const DATA_NAME = 'T-Agent Browser';
const UPDATER_FOLDER = `${DATA_NAME} Updater`;
const LEGACY_BUNDLE = `${DATA_NAME}.app`;

module.exports = { APP_NAME, DATA_NAME, UPDATER_FOLDER, LEGACY_BUNDLE };
