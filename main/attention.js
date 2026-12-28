'use strict';
// The quiet browser ('The background place' in docs/design/browser-app-shell.md): the tabs of agent sessions stay in the background, and this
// file is the only way one of them reaches the person's window. It knows when the person is needed (a question of the gate, or a session that
// asks for them), tells them once (a notification and a Dock bounce, one tab at a time), brings the tab into their window only when they click,
// and sends it back after their answer. No Electron here: the window manager, the gate and the notices are handed in.

// createAttention({ browser, control, notify, bounce, toast, t, onChange })
//   control()                        the gate control (gate-control.js), or null while the bridge is not ready
//   notify({ title, body, click })   a system notification; click() runs when the person clicks it
//   bounce()                         the Dock bounces
//   toast(shell, text)               a short line over the page of this window
//   t(text)                          the language of the app
//   onChange()                       the screens should be drawn again
function createAttention({ browser, control, notify = () => {}, bounce = () => {}, toast = () => {}, t = text => text, onChange = () => {} }) {
  const requests = new Map(); // tab id -> { taken }: a session asked for the person
  const visiting = new Map(); // tab id -> { reason: 'needed' | 'shown', backTo }: a background tab that is in a window of the person now
  const told = new Map(); // tab id -> what the person was told about (an approval id, or 'request')
  let queue = []; // the tabs that wait for the person, the longest first

  const shellOf = id => browser.tabShells().find(shell => shell.tabs.has(id)) || null;
  const titleOf = (shell, id) => shell.tabs.list().tabs.find(tab => tab.id === id);

  // What the person is needed for in a tab: the id of the question, 'request', or null.
  function needOf(gate, id) {
    const view = gate.view(id);
    const asked = view?.approval?.id || view?.crossing?.id;
    if (asked) return String(asked);
    return requests.has(id) ? 'request' : null;
  }

  function nameOf(gate, id) {
    const session = gate.view(id)?.session;
    const name = session?.name || (session?.agent === 'claude' ? 'Claude' : 'A session');
    return session?.task_title ? `${name} · ${session.task_title}` : name;
  }

  // The person sees this tab right now.
  const inSight = (shell, id) => !shell.background && shell.tabs.list().activeId === id && Boolean(shell.win.isFocused?.());

  // A session asks for the person in this tab (tabs.activate, open --active, a recording for the person).
  function request(id) {
    if (!requests.has(id)) requests.set(id, { taken: false });
    told.delete(id);
    onChange();
  }

  // Looks at every tab again: who waits, whom to tell, and which tab goes back. Cheap, and safe to call after every change.
  function update() {
    const gate = control();
    if (!gate) return;
    for (const [id, asked] of requests) {
      if (!gate.owners.has(id)) requests.delete(id);
      // Take over and then Hand back is the person's answer to a request.
      else if (gate.takenOver.has(id)) asked.taken = true;
      else if (asked.taken) requests.delete(id);
    }
    const waiting = new Map();
    for (const id of gate.owners.keys()) { if (shellOf(id)) { const need = needOf(gate, id); if (need) waiting.set(id, need); } }
    queue = [...queue.filter(id => waiting.has(id)), ...[...waiting.keys()].filter(id => !queue.includes(id))];
    for (const id of [...told.keys()]) if (!waiting.has(id)) told.delete(id);

    for (const [id, visit] of [...visiting]) {
      const shell = shellOf(id);
      if (!shell || shell.background) { visiting.delete(id); continue; }
      // Taken back: the tab is the person's now and stays.
      if (!gate.owners.has(id)) { visiting.delete(id); shell.tabs.setVisiting(id, false); continue; }
      if (visit.reason === 'needed' && !waiting.has(id) && !gate.takenOver.has(id) && !gate.gate?.stoppedTab(id)) sendBack(id, { say: true });
    }

    // One at a time: only the first in the queue is told about.
    const head = queue[0];
    if (head === undefined || told.get(head) === waiting.get(head)) return;
    told.set(head, waiting.get(head));
    const shell = shellOf(head);
    if (inSight(shell, head)) return;
    const who = nameOf(gate, head);
    notify({ title: 'T-Agent Browser', body: t(waiting.get(head) === 'request' ? `${who} asks for you` : `${who} is waiting for your answer`), click: () => { void open(head); } });
    bounce();
  }

  // The person asks for this tab (a notification, the Dock, the T button, a row of the panel). It joins the window in front, or `into`.
  // A tab that waits for them goes back after their answer; one they asked to see stays until they send it back.
  async function open(id, { into = null, row = false } = {}) {
    const gate = control();
    if (!gate || !gate.owners.has(id)) return false;
    const current = shellOf(id);
    if (!current) return false;
    const waits = Boolean(needOf(gate, id));
    let shell = current;
    if (current.background) {
      shell = into && !into.background && !into.private ? into : browser.frontWindow() || browser.openWindow({});
      await shell.ready;
      if (shell.win.isDestroyed() || shellOf(id) !== current) return false;
      const typing = browser.isTyping(shell);
      const backTo = shell.tabs.list().activeId;
      if (!browser.moveTab(id, shell, { activate: !typing })) return false;
      shell.tabs.setVisiting(id, true);
      visiting.set(id, { reason: row && !waits ? 'shown' : 'needed', backTo });
    } else {
      if (row && !waits && visiting.has(id)) visiting.get(id).reason = 'shown';
      if (!browser.isTyping(shell)) shell.tabs.activate(id);
    }
    browser.focusShell(shell);
    onChange();
    return true;
  }

  // The first tab that waits (the Dock, the T button). Resolves to false when none does.
  async function openNext(into = null) {
    const id = queue.find(each => { const shell = shellOf(each); return shell && !inSight(shell, each); });
    return id === undefined ? false : open(id, { into });
  }

  // Back to the background: after the person's answer, or when they say so. A tab the person handed over stays where it is.
  function sendBack(id, { say = false } = {}) {
    const visit = visiting.get(id);
    visiting.delete(id);
    requests.delete(id);
    const shell = shellOf(id);
    if (!visit || !shell || shell.background) { onChange(); return false; }
    // A window is not closed because its other tabs are gone.
    if (shell.tabs.count() === 1) shell.tabs.create('', { activate: false });
    const wasFront = shell.tabs.list().activeId === id;
    const title = titleOf(shell, id);
    shell.tabs.setVisiting(id, false);
    browser.moveTab(id, browser.backgroundShell());
    if (wasFront && shell.tabs.has(visit.backTo)) shell.tabs.activate(visit.backTo);
    if (say) {
      const gate = control();
      toast(shell, t(`Handed back “${gate ? nameOf(gate, id) : title?.title || ''}”, back in the background`));
    }
    onChange();
    return true;
  }

  // What the panel and the toolbar button draw: the background tabs (and every tab that waits), and the counts.
  function summary() {
    const gate = control();
    if (!gate) return { tabs: [], waiting: 0, sessions: 0 };
    const tabs = [];
    for (const [id, key] of gate.owners) {
      const shell = shellOf(id);
      if (!shell || (!shell.background && !queue.includes(id))) continue;
      const tab = titleOf(shell, id);
      const view = gate.view(id);
      tabs.push({ tabId: id, key, session: view?.session || null, title: String(tab?.title || ''), url: String(tab?.url || ''),
        state: queue.includes(id) ? 'waiting' : view?.state === 'working' ? 'running' : 'idle' });
    }
    tabs.sort((a, b) => (queue.indexOf(a.tabId) + 1 || Infinity) - (queue.indexOf(b.tabId) + 1 || Infinity) || a.tabId - b.tabId);
    return { tabs, waiting: queue.length, sessions: new Set(tabs.map(tab => tab.key)).size };
  }

  return { request, update, open, openNext, sendBack, summary, waits: id => queue.includes(id), isVisiting: id => visiting.has(id), requested: id => requests.has(id) };
}

module.exports = { createAttention };
