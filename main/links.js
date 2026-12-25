'use strict';
// Links from other programs (item 1.6, "Opening links from other programs" in docs/design/browser-app.md). When this app is the default browser,
// macOS hands it a link three ways: `open-url` (the app is running), `second-instance` (a second launch, its argv goes to the first) and the
// command line of a cold start. All three end in one place: the link opens as a new tab in the window in front (a new window if there is none).
// No Electron import here (the app object is passed in), so test/browser-app-links.test.js runs it everywhere.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isAllowedUrl, ABOUT_BLANK } = require('./tab-model');

const MAX_LINK_LENGTH = 8192;

// The one rule for a link that comes from outside: an absolute http or https address, a sane length and no control characters. The rules
// of tabs stay in force on top of it (tab-model.js isAllowedUrl: file:, javascript:, data: and our own pages are refused), and about:blank
// is not a link another program may send. Returns the normalised address, or '' when the link is refused.
function validLink(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > MAX_LINK_LENGTH || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return '';
  if (text === ABOUT_BLANK || !/^https?:\/\//i.test(text) || !isAllowedUrl(text)) return '';
  try { return new URL(text).href; } catch { return ''; }
}

// The links in a command line (a cold start or a second launch): every argument that is a valid link, in order. Flags and paths are skipped.
function linksFromArgv(argv) {
  return (Array.isArray(argv) ? argv : []).map(validLink).filter(Boolean);
}

// The address a .webloc file holds, when it is a web link; '' otherwise. plutil reads both of its formats, XML and binary.
function weblocLink(file, execFile) {
  return new Promise(resolve => {
    execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8', timeout: 5000, maxBuffer: 1 << 20 }, (error, stdout) => {
      try { resolve(error ? '' : validLink(JSON.parse(stdout).URL)); } catch { resolve(''); }
    });
  });
}

// What a document that macOS asks the app to open stands for: the file: address of an existing regular file, or the web link of a .webloc.
// '' for anything else.
async function resolveDocument(file, { stat = fs.statSync, execFile = require('node:child_process').execFile } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.length > MAX_LINK_LENGTH) return '';
  try { if (!stat(file).isFile()) return ''; } catch { return ''; }
  return /\.webloc$/i.test(file) ? weblocLink(file, execFile) : pathToFileURL(file).href;
}

// The inbox of links. `app` is Electron's app (or a fake with on, requestSingleInstanceLock, exit).
//   const inbox = createLinkInbox({ app, argv: process.argv, takeLock: true });
//   if (!inbox.owner) -> another instance runs and has been told; this process exits at once (the caller returns).
//   inbox.attach(openLink, openDocument): what came before the app was ready is delivered now, later ones at once. `openLink(url)` opens one
//   tab for a link; `openDocument(path)` opens a document from Finder.
// open-url, open-file and second-instance are registered at once because macOS can send the first one before the app is ready.
function createLinkInbox({ app, argv = [], takeLock = true, onSecondInstance = null }) {
  const pending = [];
  let deliver = null;
  let deliverFile = null;
  const waiting = []; // documents from Finder that came before attach()
  const receive = url => {
    const link = validLink(url);
    if (!link) return false;
    if (deliver) deliver(link); else pending.push(link);
    return true;
  };
  const receiveFile = file => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
    if (deliverFile) deliverFile(file); else waiting.push(file);
    return true;
  };
  const owner = takeLock ? app.requestSingleInstanceLock() : true;
  if (!owner) {
    app.exit(0);
    return { owner: false, receive, receiveFile, attach() {}, pending: () => pending.slice() };
  }
  app.on('open-url', (event, url) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    receive(url);
  });
  app.on('open-file', (event, file) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    receiveFile(file);
  });
  app.on('second-instance', (_event, secondArgv) => {
    if (onSecondInstance) onSecondInstance();
    for (const link of linksFromArgv(secondArgv)) receive(link);
  });
  for (const link of linksFromArgv(argv)) receive(link);
  return {
    owner: true,
    receive,
    receiveFile,
    attach(openLink, openDocument = null) {
      deliver = openLink;
      while (pending.length) openLink(pending.shift());
      deliverFile = openDocument;
      while (openDocument && waiting.length) openDocument(waiting.shift());
    },
    pending: () => pending.slice(),
  };
}

// Opens a link in the window in front as a new, active tab, or in a new window when there is none. `browser` is the window manager of window.js.
// `local: true` is for a document the person chose (File > Open File, Finder): the address may be a file.
// `any: true` is for File > Open File alone, which acts on the window in front, also a private one; a link from another program and a
// document from Finder go to a normal window.
function openLinkInFront(browser, url, { local = false, any = false } = {}) {
  const shell = any && browser.frontAny ? browser.frontAny() : browser.frontWindow();
  if (!shell) {
    browser.openWindow(local ? { restore: { tabs: [{ url, title: '' }], activeIndex: 0 } } : { startUrl: url });
    return 'window';
  }
  shell.tabs.create(url, { local });
  if (shell.win && !shell.win.isDestroyed()) {
    if (shell.win.isMinimized()) shell.win.restore();
    shell.win.show();
    shell.win.focus();
  }
  return 'tab';
}

module.exports = { resolveDocument, MAX_LINK_LENGTH, validLink, linksFromArgv, createLinkInbox, openLinkInFront };
