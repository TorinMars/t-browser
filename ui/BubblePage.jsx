import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { permissionLabel } from './internal-model.mjs';
import { PrivateTheme } from './private-theme.jsx';
import { TabSearch } from './TabSearch.jsx';
import { SuggestionRows } from './SuggestionRows.jsx';
import { BookmarkTree } from './BookmarkTree.jsx';

// The bubble over a page (main/bubbles.js, "Bubble layer" in docs/design/browser-app-bubbles.md): the view is a box with a transparent margin
// for its shadow. This page draws the box of the kind it is told, reports the box's natural height, and asks to close.
const MARGIN = 12; // main/bubbles.js MARGIN

const CONNECTIONS = {
  secure: { icon: 'lock', color: 'success.main', title: 'Connection is secure', text: 'What you send to this site is private on the way.' },
  insecure: { icon: 'warning', color: 'warning.main', title: 'Connection is not secure', text: 'Do not type passwords or card numbers on this site. Others on the network can read what you send.' },
  certificate: { icon: 'warning', color: 'warning.main', title: 'Certificate problem', text: 'You chose to open this site although its certificate could not be checked.' },
  warning: { icon: 'warning', color: 'warning.main', title: 'Certificate problem', text: 'The certificate of this site could not be checked.' },
};
const STATES = [['ask', 'Ask'], ['allow', 'Allow'], ['block', 'Block']];
const ROW = { display: 'flex', alignItems: 'center', gap: 1.5, px: 2, minHeight: 40 };
const cookieText = count => (count === 0 ? 'No cookies in use' : count === 1 ? '1 cookie in use' : `${count} cookies in use`);

function Row({ icon, color = 'text.secondary', children, ...rest }) {
  return (
    <Box {...rest} sx={{ ...ROW, ...rest.sx }}>
      {icon && <Box sx={{ display: 'flex', flex: 'none', color }}><Icon name={icon} size={20} /></Box>}
      {children}
    </Box>
  );
}

function PageInfo({ api, data }) {
  // The rows of the permissions are those saved when the bubble opened: one set back to Ask stays until the bubble is opened again.
  const [rows, setRows] = useState(data.permissions);
  const [problem, setProblem] = useState('');
  const connection = CONNECTIONS[data.warningPage ? 'warning' : data.connection];
  const failed = () => setProblem('The site settings cannot be changed');
  const change = (kind, value) => api.site.set(data.origin, kind, value).then(() => { setProblem(''); setRows(current => current.map(row => (row.kind === kind ? { kind, value } : row))); }).catch(failed);
  const reset = () => api.site.remove(data.origin).then(() => { setProblem(''); setRows([]); }).catch(failed);
  return (
    <Box id="pageInfo" sx={{ py: 0.5 }}>
      <Row sx={{ pl: 2, pr: 1 }}>
        <Typography id="bubbleTitle" variant="subtitle1" component="h2" translate="no" noWrap title={data.host} sx={{ flex: 1, minWidth: 0 }}>{data.host}</Typography>
        <IconButton id="bubbleClose" aria-label="Close" title="Close" onClick={() => api.bubble.close('button')} sx={{ width: 32, height: 32 }}><Icon name="close" size={18} /></IconButton>
      </Row>
      <Box id="connection" data-state={data.warningPage ? 'warning' : data.connection} sx={{ display: 'flex', gap: 1.5, px: 2, pb: 1 }}>
        <Box sx={{ display: 'flex', flex: 'none', pt: 0.25, color: connection.color }}><Icon name={connection.icon} size={20} /></Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2">{connection.title}</Typography>
          <Typography variant="caption" component="p" color="text.secondary">{connection.text}</Typography>
        </Box>
      </Box>
      <Divider />
      <Typography variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', px: 2, pt: 0.5 }}>Permissions</Typography>
      {rows.map(row => (
        <Row key={row.kind} className="permission" data-kind={row.kind} sx={{ py: 0.5 }}>
          <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>{permissionLabel(row.kind)}</Typography>
          <TextField select size="small" value={row.value} onChange={event => change(row.kind, event.target.value)} sx={{ width: 108, flex: 'none', '& select': { py: '6px', fontSize: 14 } }}
            slotProps={{ select: { native: true }, htmlInput: { 'aria-label': permissionLabel(row.kind) } }}>
            {STATES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </TextField>
        </Row>
      ))}
      {!rows.length && <Typography id="noPermissions" variant="body2" color="text.secondary" sx={{ px: 2, py: 0.5 }}>This site has asked for nothing yet.</Typography>}
      {rows.length > 0 && <Button id="resetPermissions" onClick={reset} sx={{ ml: 1, my: 0.5 }}>Reset permissions</Button>}
      {problem && <Typography role="alert" variant="body2" color="error.main" sx={{ px: 2 }}>{problem}</Typography>}
      <Divider />
      <Row icon="siteData" id="cookies" sx={{ py: 1 }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2">Cookies and site data</Typography>
          <Typography id="cookieCount" variant="caption" component="p" color="text.secondary">{cookieText(data.cookies)}</Typography>
        </Box>
      </Row>
      {!data.private && (
        <ButtonBase id="siteSettings" onClick={() => api.site.settings()} sx={{ ...ROW, width: '100%', justifyContent: 'flex-start', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>
          <Box sx={{ display: 'flex', flex: 'none', color: 'text.secondary' }}><Icon name="setting" size={20} /></Box>
          <Typography variant="body2" sx={{ flex: 1, textAlign: 'left' }}>Site settings</Typography>
          <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name="link" size={16} /></Box>
        </ButtonBase>
      )}
    </Box>
  );
}

function Bookmark({ api, data, opening }) {
  const [title, setTitle] = useState(data.title);
  const [parentId, setParentId] = useState(data.parentId);
  const edit = next => { api.bubble.draft(opening, { title, parentId, ...next }); };
  const done = async event => {
    event.preventDefault();
    try {
      if (title !== data.title) await api.bookmarks.update(data.id, { title });
      if (parentId !== data.parentId) await api.bookmarks.move(data.id, { parentId });
    } finally { api.bubble.close('done'); }
  };
  const remove = async () => {
    try { await api.bookmarks.remove(data.id); } finally { api.bubble.close('remove'); }
  };
  return (
    <Box id="bookmarkBubble" component="form" onSubmit={done} sx={{ display: 'flex', flexDirection: 'column', gap: 2, p: 2 }}>
      <Typography id="bubbleTitle" variant="subtitle1" component="h2">{data.added ? 'Bookmark added' : 'Edit bookmark'}</Typography>
      <TextField id="bookmarkName" label="Name" size="small" fullWidth autoComplete="off" value={title} slotProps={{ htmlInput: { spellCheck: false } }}
        onChange={event => { setTitle(event.target.value); edit({ title: event.target.value }); }} />
      <TextField id="bookmarkFolder" select label="Folder" size="small" fullWidth value={parentId} slotProps={{ select: { native: true } }}
        onChange={event => { setParentId(event.target.value); edit({ parentId: event.target.value }); }}
        onKeyDown={event => { if (event.key === 'Enter') done(event); }}>
        {data.folders.map(folder => (
          <option key={folder.id} value={folder.id} translate={folder.depth ? 'no' : undefined}>{`${'\u00a0\u00a0\u00a0\u00a0'.repeat(folder.depth)}${folder.title}`}</option>
        ))}
      </TextField>
      <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
        <Button id="bookmarkRemove" type="button" color="error" onClick={remove}>Remove</Button>
        <Button id="bookmarkDone" type="submit" variant="contained">Done</Button>
      </Box>
    </Box>
  );
}

// The address field's list. The keyboard stays in the field: it highlights and it closes, this only draws and says what the pointer does.
function Suggestions({ api, data }) {
  return <SuggestionRows items={data.rows} highlight={data.highlight} onPick={item => api.suggestions.pick(item.url)} onHover={index => api.suggestions.hover(index)} />;
}

const SCREENS = { pageInfo: PageInfo, bookmark: Bookmark, tabSearch: TabSearch, suggestions: Suggestions };
// The kind that hangs from its anchor with no gap and never has the keyboard (main/bubbles.js KINDS).
const LIST = 'suggestions';
const FOCUSABLE = 'button:not([disabled]), input:not([type="hidden"]), select, [tabindex]:not([tabindex="-1"])';

export function BubblePage({ api }) {
  const [state, setState] = useState(null);
  const box = useRef(null);
  const content = useRef(null);
  const reported = useRef('');
  const opening = state ? state.opening : 0;

  useEffect(() => {
    const stop = api.bubble.on(setState);
    api.bubble.state().then(next => setState(current => current || next)).catch(() => {});
    return stop;
  }, [api]);

  // The natural height of the box: the main process gives the view that height (up to the room there is) and shows it.
  const report = () => {
    if (!content.current || !opening) return;
    const height = content.current.offsetHeight;
    const key = `${opening}:${height}`;
    if (height && reported.current !== key) { reported.current = key; api.bubble.size(opening, height); }
  };
  useLayoutEffect(report);
  useEffect(() => {
    if (!content.current) return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [opening]); // eslint-disable-line react-hooks/exhaustive-deps

  // Shown: the keyboard goes into the box; the name of a bookmark is selected, so typing replaces it.
  const shown = Boolean(state?.shown);
  const list = state?.kind === LIST;
  useEffect(() => {
    if (!shown || !box.current || list) return;
    const name = box.current.querySelector('#bookmarkName');
    const first = name || box.current.querySelector(FOCUSABLE);
    if (first) first.focus();
    if (name) name.select();
  }, [shown, opening, list]);

  // Escape closes; Tab stays inside the box. (A native choice list takes its own Escape before the page sees it.)
  useEffect(() => {
    const onKey = event => {
      if (event.isComposing || event.keyCode === 229) return; // the key belongs to the input method
      if (event.key === 'Escape') { event.preventDefault(); api.bubble.close('escape'); return; }
      if (event.key !== 'Tab' || !box.current) return;
      const items = [...box.current.querySelectorAll(FOCUSABLE)];
      if (!items.length) return;
      const at = items.indexOf(document.activeElement);
      const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1) % items.length;
      event.preventDefault();
      items[next].focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [api]);

  // The folder tree places its own columns in a view that covers the window below the bookmarks bar.
  if (state?.kind === 'bookmarkTree') {
    return (
      <PrivateTheme on={state.data.private === true}>
        <BookmarkTree key={state.opening} api={api} data={state.data} opening={state.opening} />
      </PrivateTheme>
    );
  }
  const Screen = state ? SCREENS[state.kind] : null;
  if (!Screen) return null;
  return (
    <PrivateTheme on={state.data.private === true}>
      {/* The margin belongs to what lies behind: a press there is a click outside. */}
      <Box id="bubbleMargin" onMouseDown={event => { if (event.target === event.currentTarget) api.bubble.close('outside'); }} sx={{ p: `${list ? 0 : MARGIN}px ${MARGIN}px ${MARGIN}px`, height: '100vh', boxSizing: 'border-box' }}>
        <Paper id="bubble" ref={box} role={list ? undefined : 'dialog'} aria-labelledby={list ? undefined : 'bubbleTitle'} data-kind={state.kind} elevation={8}
          sx={{ maxHeight: '100%', overflow: 'auto', borderRadius: list ? '0 0 8px 8px' : '12px', boxShadow: '0 3px 10px 1px rgba(0,0,0,0.5)', color: 'text.primary' }}>
          <Box ref={content} sx={{ overflow: 'hidden' }}>
            <Screen key={state.opening} api={api} data={state.data} opening={state.opening} />
          </Box>
        </Paper>
      </Box>
    </PrivateTheme>
  );
}
