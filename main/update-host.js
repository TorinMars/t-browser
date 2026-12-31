'use strict';
// The toolbar's side of updating: what the UI windows ask about a built version that waits, and what they are told. "Updating from the app" in
// docs/design/browser-app-updates.md.
const { CHROME_CHANNELS, COMMAND_CHANNEL, COMMANDS } = require('./ipc-surface');

// Returns tell(), which every UI window (also a private one) hears the state with.
function installUpdateHost({ ipcMain, browser, updater }) {
  const fromUi = (channel, run) => ipcMain.handle(channel, event => {
    if (!browser.everyShellOf(event)) throw new Error('Not allowed');
    return run();
  });
  fromUi(CHROME_CHANNELS.update, () => ({ version: updater.waiting() }));
  fromUi(CHROME_CHANNELS.updateRestart, () => { void updater.restartNow(); return true; });
  return () => {
    const payload = { version: updater.waiting() };
    for (const shell of browser.everyShell()) {
      if (!shell.win.webContents.isDestroyed()) shell.win.webContents.send(COMMAND_CHANNEL, { name: COMMANDS.update, payload });
    }
  };
}

module.exports = { installUpdateHost };
