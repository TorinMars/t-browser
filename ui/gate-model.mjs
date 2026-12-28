// Item 2.5: the sentences of the permission gate's screens (the banner, the panel, the dialogs), built from the shared gate's `approval`, `crossing` and
// view objects (shared/gate.js). Pure; tested by test/browser-app-gate.test.js. Each sentence is one string, so the language layer can
// translate it (public/js/i18n-zh-ui.js).
import { agoText } from './model.mjs';

// A session's own words are never translated: I18n.keep() marks them inside a sentence that is (vendor/t-agent/public/js/i18n.js).
const own = value => globalThis.I18n?.keep?.(value) ?? value;
const cut = (value, max) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);
const agentName = session => (session?.agent === 'claude' ? 'Claude' : '');

// The session as "name · task title", so that two sessions of one task differ; each part cut to `max` characters.
export const whoIs = (session, max = 40) => {
  const name = session?.name ? own(cut(session.name, max)) : agentName(session) || 'A session';
  return session?.task_title ? `${name} · ${own(cut(session.task_title, max))}` : name;
};

// The rows of the list of sessions, in the engine's order: the first line is the session's own name (else the agent's), the second the task,
// the agent and the state. Rows that would read the same get a number, given by the key so that it stays when the engine reorders them.
export function sessionRows(sessions, now = Date.now()) {
  const rows = sessions.map(session => ({
    key: session.key,
    named: Boolean(session.name),
    name: session.name || agentName(session) || 'A session',
    task: session.task_title || '',
    agent: agentName(session),
    state: session.state || 'idle',
    used: session.last_browser_at ? `last used ${agoText(session.last_browser_at, now).replace(/^Just/, 'just')}` : '',
    number: 0,
  }));
  const groups = new Map();
  for (const row of rows) {
    const same = JSON.stringify([row.name, row.task, row.agent]);
    groups.set(same, [...(groups.get(same) || []), row]);
  }
  for (const group of groups.values()) {
    if (group.length > 1) [...group].sort((a, b) => (a.key < b.key ? -1 : 1)).forEach((row, index) => { row.number = index + 1; });
  }
  return rows;
}

// The whole text of a row, for its tooltip.
export const sessionRowTitle = row => [`${row.named ? own(row.name) : row.name}${row.number ? ` (${row.number})` : ''}`, row.task && own(row.task), row.agent, row.state, row.used]
  .filter(Boolean).join(' · ');

export function bannerText(view, max, { requested = false } = {}) {
  const who = whoIs(view.session, max);
  if (requested && !view.takenOver && !view.approval && !view.crossing) return `${who} asks for you`;
  if (view.takenOver) return `You have control. ${who} is paused.`;
  if (view.paused) return `${who} is paused in this tab`;
  if (view.approval || view.crossing) return `${who} is waiting for your answer`;
  if (view.state === 'working') return `${who} is working in this tab`;
  return `${who} has this tab`;
}

// The T button of the toolbar: who waits comes first, else how many sessions work in the background.
export function attentionBadge(attention) {
  if (attention?.waiting) return { text: String(attention.waiting), waiting: true, title: `${attention.waiting} waiting for you` };
  if (attention?.sessions) return { text: String(attention.sessions), waiting: false, title: `${attention.sessions} sessions in the background` };
  return { text: '', waiting: false, title: 'Session panel' };
}

// The rows of "Background tabs": the session's name and task as in the session list, the tab's title and site, and the state.
export const backgroundRows = tabs => (tabs || []).map(tab => {
  let site = '';
  try { site = new URL(tab.url).host; } catch { /* no address yet */ }
  return {
    tabId: tab.tabId, state: tab.state, name: tab.session?.name || agentName(tab.session) || 'A session', named: Boolean(tab.session?.name), task: tab.session?.task_title || '',
    page: [tab.title, site].filter(Boolean).join(' · '),
  };
});

export function countdown(expiresAt, now = Date.now()) {
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

const TITLES = {
  click: 'Allow this click?', type: 'Allow this typing?', press: 'Allow this key press?', fill: 'Allow filling these fields?', check: 'Allow this change?',
  select: 'Allow this choice?', upload: 'Allow this upload?', drag: 'Allow this drag?', request: 'Allow this request?', script: 'Allow this script?',
  dialog: 'Allow answering this dialog?', download: 'Allow this download?',
};
const WHY = {
  secret: 'This goes into a password or payment field.',
  own_page: 'This acts on the page of T-Agent itself.',
  frame: 'This clicks inside an embedded frame that cannot be read.',
};

const quoted = name => (name ? `“${name}”` : '');

function actionSentence(approval) {
  const { action = {}, target = {} } = approval;
  const name = action.name;
  switch (action.verb) {
    case 'click': return name ? `Click ${quoted(name)}` : 'Click on the page';
    case 'type': return name ? `Type into ${quoted(name)}` : 'Type on the page';
    case 'press': return name ? `Press a key on ${quoted(name)}` : 'Press a key on the page';
    case 'fill': return `Fill ${action.n || 'some'} fields`;
    case 'check': return name ? `Change ${quoted(name)}` : 'Change a checkbox';
    case 'select': return name ? `Choose in ${quoted(name)}` : 'Choose an option';
    case 'upload': return `Upload ${action.n || 'some'} files`;
    case 'drag': return name ? `Drag onto ${quoted(name)}` : 'Drag on the page';
    case 'request': return `Send a ${action.http_method || 'POST'} request`;
    case 'script': return 'Run a script in the page';
    case 'dialog': return target.dialog?.type === 'confirm' ? 'Accept a confirm dialog' : 'Answer a dialog';
    case 'download': return `Download ${quoted(name)}`;
    default: return 'Do something on the page';
  }
}

const fileLine = file => (Number.isFinite(file.bytes) ? `${file.name} (${Math.max(1, Math.round(file.bytes / 1024))} KB)` : file.name);

// The extra lines of the question: page text and addresses, never translated.
export function detailLines(approval) {
  const target = approval.target || {};
  const lines = [];
  if (target.context) lines.push(target.context);
  if (target.href) lines.push(target.href);
  if (target.request?.url) lines.push(`${target.request.method} ${target.request.url}`);
  if (target.script?.text) lines.push(target.script.text);
  if (target.dialog?.message) lines.push(target.dialog.message);
  for (const file of target.files || []) lines.push(fileLine(file));
  if (target.dir) lines.push(target.dir);
  return lines;
}

export function alwaysLabel(approval) {
  const site = approval.site?.label || 'this site';
  const verb = approval.action?.verb;
  if (verb === 'request') return `Always allow ${approval.action.http_method || 'POST'} on ${site}`;
  if (verb === 'script') return `Always allow scripts on ${site}`;
  if (verb === 'download') return `Always allow downloads on ${site}`;
  return `Always allow this on ${site}`;
}

export function approvalModel(approval, session) {
  return {
    title: TITLES[approval.action?.verb] || 'Allow this action?',
    who: `${whoIs(session)} wants to:`,
    what: actionSentence(approval),
    where: approval.site?.label ? `On ${approval.site.label}` : '',
    warning: WHY[String(approval.risk || '').split(':')[0]] || '',
    lines: detailLines(approval),
    answers: (approval.answers || []).map(answer => ({ answer, label: answer === 'deny' ? 'Deny' : answer === 'allow_once' ? 'Allow once' : alwaysLabel(approval) })),
    note: approval.can_always && approval.action?.verb === 'script'
      ? `Always allow lets this session run any script on ${approval.site?.label || 'this site'} without asking.` : '',
  };
}

export function crossingModel(crossing, session) {
  const from = crossing.from?.site?.label || 'the last page';
  const to = crossing.to?.site?.label || 'another site';
  return {
    title: 'Allow another site?',
    text: crossing.cause === 'agent' ? `${whoIs(session)} asks to go from ${from} to ${to}.` : `This tab went from ${from} to ${to}, which this handover does not cover.`,
    answers: [
      { answer: 'take_back', label: 'Take back this page' },
      { answer: 'go_back', label: crossing.cause === 'agent' ? `Stay on ${from}` : `Go back to ${from}` },
      { answer: 'allow_once', label: 'Allow once' },
      { answer: 'allow_handover', label: `Allow ${to} too` },
    ],
  };
}

export const decisionLabel = result => ({ allowed_once: 'Allowed once', allowed_always: 'Always allowed', denied: 'Denied', no_answer: 'No answer' }[result] || result);
