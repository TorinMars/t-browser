'use strict';
// The T-Agent server modules some tests pair the app with. They stay in the t-agent repository: set T_AGENT_DIR to a checkout of it (with its
// packages installed) to run those cases; without it they are skipped with the reason `skipTAgent`.
// A run with T_AGENT_DIR loads server code of that checkout: run it with temporary agent homes (CLAUDE_CONFIG_DIR, CODEX_HOME, HOME).
const path = require('node:path');

const dir = process.env.T_AGENT_DIR ? path.resolve(process.env.T_AGENT_DIR) : '';
const skipTAgent = dir ? false : 'T_AGENT_DIR is not set (a checkout of the t-agent repository)';

// The module `name` (a path inside t-agent, such as 'services/browser-bridge'), or undefined when T_AGENT_DIR is not set.
const tAgent = name => (dir ? require(path.join(dir, name)) : undefined);

// Waits until `check` returns something truthy (the same as waitFor of test/helpers/fake-browser-ext.js in t-agent, for cases that run without it).
async function waitFor(check, { timeoutMs = 3000, stepMs = 10 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
}

module.exports = { T_AGENT_DIR: dir, skipTAgent, tAgent, waitFor };
