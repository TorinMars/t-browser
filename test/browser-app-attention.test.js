// The quiet browser (main/attention.js): who waits for the person, what they are told, and when a tab comes to them and goes back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAttention } = require('../main/attention');

// A browser of fake shells: each has an ordered list of tab ids and the active one.
function fixture() {
  const log = { notices: [], bounces: 0, toasts: [], raised: [] };
  const makeShell = (id, background, ids = []) => {
    const list = [...ids];
    const shell = {
      id, background, private: false, ready: Promise.resolve(), win: { isDestroyed: () => false, isFocused: () => false }, active: ids[0] ?? null, visiting: new Set(),
      tabs: {
        has: tab => list.includes(tab), count: () => list.length,
        list: () => ({ activeId: shell.active, tabs: list.map(tab => ({ id: tab, title: `Tab ${tab}`, url: `https://s${tab}.example/` })) }),
        activate: tab => { shell.active = tab; }, setVisiting: (tab, on) => { if (on) shell.visiting.add(tab); else shell.visiting.delete(tab); },
        create: () => { list.push(99); }, list_: list,
      },
    };
    return shell;
  };
  const person = makeShell(1, false, [1, 2]);
  const background = makeShell(2, true, [10, 11]);
  let typing = false;
  const browser = {
    tabShells: () => [person, background], frontWindow: () => person, openWindow: () => person, backgroundShell: () => background,
    isTyping: () => typing, focusShell: shell => log.raised.push(shell.id),
    moveTab: (tab, to, { activate = false } = {}) => {
      const from = [person, background].find(each => each.tabs.has(tab));
      from.tabs.list_.splice(from.tabs.list_.indexOf(tab), 1);
      if (from.active === tab) from.active = from.tabs.list_[0] ?? null;
      to.tabs.list_.push(tab);
      if (activate) to.active = tab;
      return true;
    },
  };
  const approvals = new Map();
  const stopped = new Set();
  const gate = {
    owners: new Map([[10, 'a'], [11, 'b']]), takenOver: new Set(), gate: { stoppedTab: id => stopped.has(id) },
    view: id => ({ approval: approvals.get(id) || null, session: { name: `session ${id}`, task_title: 'Task' }, state: 'working' }),
  };
  const attention = createAttention({
    browser, control: () => gate, notify: notice => log.notices.push(notice), bounce: () => { log.bounces += 1; }, toast: (_shell, text) => log.toasts.push(text),
  });
  return { attention, gate, approvals, stopped, person, background, log, setTyping: value => { typing = value; } };
}

test('a question is told once, one tab at a time, and nothing of the person changes until they click', () => {
  const f = fixture();
  f.approvals.set(10, { id: 'q1' });
  f.approvals.set(11, { id: 'q2' });
  f.attention.update();
  f.attention.update();
  assert.equal(f.log.notices.length, 1);
  assert.equal(f.log.bounces, 1);
  assert.match(f.log.notices[0].body, /session 10 · Task is waiting for your answer/);
  assert.equal(f.person.active, 1);
  assert.deepEqual(f.log.raised, []);
  assert.deepEqual(f.attention.summary().tabs.map(tab => [tab.tabId, tab.state]), [[10, 'waiting'], [11, 'waiting']]);
  assert.equal(f.attention.summary().waiting, 2);
});

test('a click brings the tab, the answer sends it back and tells the next one', async () => {
  const f = fixture();
  f.approvals.set(10, { id: 'q1' });
  f.approvals.set(11, { id: 'q2' });
  f.attention.update();
  await f.attention.openNext();
  assert.equal(f.person.active, 10);
  assert.ok(f.person.visiting.has(10));
  assert.deepEqual(f.log.raised, [1]);
  f.approvals.delete(10);
  f.attention.update();
  assert.ok(f.background.tabs.has(10), 'back in the background');
  assert.equal(f.person.active, 1, 'the person is on their own tab again');
  assert.match(f.log.toasts[0], /session 10 · Task/);
  assert.equal(f.log.notices.length, 2, 'the next one is told now');
});

test('while the person types, the tab joins without being switched to', async () => {
  const f = fixture();
  f.approvals.set(10, { id: 'q1' });
  f.attention.update();
  f.setTyping(true);
  await f.attention.open(10);
  assert.ok(f.person.tabs.has(10));
  assert.equal(f.person.active, 1);
});

test('a tab the person asked to see stays until they send it back', async () => {
  const f = fixture();
  await f.attention.open(10, { row: true });
  f.approvals.set(10, { id: 'q1' });
  f.attention.update();
  f.approvals.delete(10);
  f.attention.update();
  assert.ok(f.person.tabs.has(10), 'stays');
  assert.equal(f.attention.sendBack(10), true);
  assert.ok(f.background.tabs.has(10));
});

test('Show on a waiting row is the way to answer it, so it goes back', async () => {
  const f = fixture();
  f.approvals.set(10, { id: 'q1' });
  f.attention.update();
  await f.attention.open(10, { row: true });
  f.approvals.delete(10);
  f.attention.update();
  assert.ok(f.background.tabs.has(10));
});

test('a request for the person ends with Take over and Hand back; a taken back tab stays', async () => {
  const f = fixture();
  f.attention.request(10);
  f.attention.update();
  assert.match(f.log.notices[0].body, /asks for you/);
  await f.attention.open(10);
  f.gate.takenOver.add(10);
  f.stopped.add(10);
  f.attention.update();
  assert.ok(f.person.tabs.has(10), 'the person has control');
  f.gate.takenOver.delete(10);
  f.stopped.delete(10);
  f.attention.update();
  assert.ok(f.background.tabs.has(10), 'handed back');

  await f.attention.open(11, { row: true });
  f.gate.owners.delete(11);
  f.attention.update();
  assert.ok(f.person.tabs.has(11) && !f.person.visiting.has(11), 'the person took it back: it is theirs');
});
