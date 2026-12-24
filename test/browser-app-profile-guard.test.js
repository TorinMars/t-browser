'use strict';
// Keeps test runs away from the person's own profile: every start of Electron in test/ must name a profile folder of its own with
// TAGENT_BROWSER_USER_DATA. Without it the app uses ~/Library/Application Support/T-Agent Browser. This reads the sources only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The ways a test starts Electron: Playwright's launcher, or the executable run as a program.
const START = /(?:\b_electron|\belectron)\s*\.\s*launch\s*\(|\b(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(\s*ELECTRON\b/g;

// The text of the call that opens at the "(" at or after `from`, up to its closing ")".
function callText(source, from) {
  const open = source.indexOf('(', from);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '(') depth += 1;
    else if (source[index] === ')' && (depth -= 1) === 0) return source.slice(from, index + 1);
  }
  return source.slice(from);
}

function javascriptBelow(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return javascriptBelow(file);
    return /\.[cm]?js$/.test(entry.name) && file !== __filename ? [file] : [];
  });
}

test('every start of Electron in the tests names its own profile folder', () => {
  let starts = 0;
  const without = [];
  for (const file of javascriptBelow(__dirname)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(START)) {
      starts += 1;
      if (!/\bTAGENT_BROWSER_USER_DATA\s*:/.test(callText(source, match.index))) {
        without.push(`${path.relative(__dirname, file)}:${source.slice(0, match.index).split('\n').length}`);
      }
    }
  }
  assert.ok(starts > 0, 'the starts were found');
  assert.deepEqual(without, [], 'starts of Electron without TAGENT_BROWSER_USER_DATA');
});
