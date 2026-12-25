'use strict';
// Local files in a tab: which text a person typed names one, and what the address field shows for it. Only the person opens a local file
// (tabs.js has the rules of a tab). No Electron import here, so test/browser-app-local-files.test.js runs it everywhere.
// "Local files" in docs/design/browser-app-shell.md.
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');

const MAX_LENGTH = 8192;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// What File > Open File offers: one filter with everything first, then by kind. The names are shown translated.
const KINDS = Object.freeze([
  ['Web pages', ['html', 'htm', 'xhtml', 'xht']],
  ['PDF documents', ['pdf']],
  ['Images', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']],
  ['Text files', ['txt', 'json', 'xml']],
  ['Audio and video', ['mp4', 'webm', 'mp3', 'wav']],
]);
const openFileFilters = (t = text => text) => [['All supported files', KINDS.flatMap(([, extensions]) => extensions)], ...KINDS]
  .map(([name, extensions]) => ({ name: t(name), extensions: [...extensions] }));

// A file: address of this computer (no other host).
function isFileUrl(value) {
  const text = String(value ?? '');
  if (!/^file:/i.test(text)) return false;
  try { const url = new URL(text); return url.protocol === 'file:' && (url.host === '' || url.host === 'localhost'); } catch { return false; }
}

// What a person typed, as a file: address, or null: a file: address (also with one slash), an absolute path, or a path that starts with ~/.
// Nothing relative and no other scheme.
function fileUrlFromInput(raw, { home = os.homedir() } = {}) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > MAX_LENGTH || CONTROL_CHARS.test(text)) return null;
  if (/^file:/i.test(text)) return isFileUrl(text) ? new URL(text).href : null;
  if (text.startsWith('~/')) return pathToFileURL(path.join(home, text.slice(2))).href;
  // "//host/page" is an address without its scheme, not a path.
  if (text.startsWith('/') && !text.startsWith('//')) return pathToFileURL(text).href;
  return null;
}

// The decoded path of a file: address, or '' when it has none.
function displayPath(value) {
  if (!isFileUrl(value)) return '';
  try { return fileURLToPath(value); } catch { return ''; }
}

module.exports = { MAX_LENGTH, openFileFilters, isFileUrl, fileUrlFromInput, displayPath };
