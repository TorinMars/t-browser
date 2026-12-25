// The user agent pages see is Chrome's: main/user-agent.js. "User agent" in docs/design/browser-app-shell.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromeUserAgent } = require('../main/user-agent');

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.65 Safari/537.36';
const platform = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';

test("the app's token and Electron's are taken out, everything else stays", () => {
  for (const token of ['t-agent-browser/3.1.0', 'T-Agent Browser/3.1.0', 'TAgentBrowser/3.1.0', 'T-AgentBrowser/3.1.0']) {
    assert.equal(chromeUserAgent(`${platform} ${token} Chrome/146.0.7680.65 Electron/45.8.2 Safari/537.36`), CHROME, token);
  }
});

test('a string without the tokens comes back as it is', () => {
  assert.equal(chromeUserAgent(CHROME), CHROME);
  assert.equal(chromeUserAgent(`${platform} Chrome/146.0.7680.65 Electron/45.8.2 Safari/537.36`), CHROME);
  assert.equal(chromeUserAgent(''), '');
  assert.equal(chromeUserAgent(undefined), '');
});

test('the app sets it before any session is made', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8');
  const set = source.indexOf('app.userAgentFallback = chromeUserAgent(app.userAgentFallback);');
  assert.ok(set > 0);
  for (const later of ['session.fromPartition(', 'session.defaultSession', 'app.whenReady()', 'createLinkInbox']) assert.ok(set < source.indexOf(later), later);
});
