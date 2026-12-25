import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { agoText, hostOf, matchTabs, soundState, tabLabel, windowNumbers } from './model.mjs';
import { TabIcon } from './TabIcon.jsx';

// Tab search (main/bubbles.js kind tabSearch, main/tab-search.js): the open tabs of the windows of this kind and the tabs closed last, filtered by
// what is typed. Up and Down move the highlight, Return or a click goes there, the button of a row closes its tab and the list stays.
const LINE = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const rowKey = row => (row.key === undefined ? `tab-${row.id}` : `closed-${row.key}`);

function Heading({ children }) {
  return <Typography variant="caption" component="h3" color="text.secondary" sx={{ display: 'block', px: 2, pt: 1, pb: 0.5, fontWeight: 500 }}>{children}</Typography>;
}

export function TabSearch({ api, data }) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const list = useRef(null);
  const tabs = useMemo(() => matchTabs(data.tabs, query), [data.tabs, query]);
  const closed = useMemo(() => matchTabs(data.closed, query), [data.closed, query]);
  const numbers = useMemo(() => windowNumbers(data.tabs, data.windowId), [data.tabs, data.windowId]);
  const rows = [...tabs, ...closed];
  const at = Math.min(highlight, rows.length - 1); // the list may have become shorter

  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [at]);

  const go = row => { if (row) { if (row.key === undefined) api.tabs.go(row.windowId, row.id); else api.tabs.reopen(row.key); } };
  const onKeyDown = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return; // the key belongs to the input method
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length) setHighlight((at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
    } else if (event.key === 'Enter') { event.preventDefault(); go(rows[at]); }
  };

  const row = (item, index) => {
    const isClosed = item.key !== undefined;
    const sound = isClosed ? null : soundState(item);
    const number = isClosed ? 1 : numbers.get(item.windowId);
    const label = tabLabel(item, data.private);
    return (
      <Box key={rowKey(item)} role="option" aria-selected={index === at} className={`tabRow ${isClosed ? 'closed' : 'open'}`} data-id={isClosed ? item.key : item.id}
        onClick={() => go(item)} onMouseMove={() => { if (index !== at) setHighlight(index); }}
        sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, height: 44, cursor: 'pointer', bgcolor: index === at ? 'action.selected' : 'transparent' }}>
        <TabIcon tab={isClosed ? { ...item, favicon: item.icon } : item} privateWindow={data.private} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box className="tabRowTitle" translate={item.title ? 'no' : undefined} sx={{ fontSize: 13, ...LINE }}>{label}</Box>
          <Box sx={{ display: 'flex', fontSize: 12, color: 'text.secondary', minWidth: 0 }}>
            <Box component="span" className="tabRowHost" translate="no" sx={LINE}>{hostOf(item.url)}</Box>
            {number > 1 && <Box component="span" sx={{ flex: 'none', whiteSpace: 'pre' }}>{hostOf(item.url) ? ' \u00b7 ' : ''}<span className="tabRowWindow">{`Window ${number}`}</span></Box>}
          </Box>
        </Box>
        {item.agent && <Box component="span" className="agent-dot" role="img" aria-label="An agent session is working in this tab" title="An agent session is working in this tab" sx={{ width: 8, height: 8, flex: 'none', borderRadius: '50%', bgcolor: 'secondary.main' }} />}
        {sound && <Box className="sound" data-state={sound} sx={{ display: 'flex', flex: 'none', color: 'text.secondary' }}><Icon name={sound === 'muted' ? 'tabMuted' : 'tabSound'} size={16} /></Box>}
        {isClosed && <Box component="span" className="ago" sx={{ flex: 'none', fontSize: 12, color: 'text.secondary' }}>{agoText(item.at, data.now)}</Box>}
        {!isClosed && index === at && (
          <IconButton className="tabRowClose" aria-label="Close tab" title="Close tab" size="small" tabIndex={-1}
            onClick={event => { event.stopPropagation(); api.tabs.close(item.windowId, item.id); }} sx={{ width: 24, height: 24, flex: 'none' }}>
            <Icon name="close" size={14} />
          </IconButton>
        )}
      </Box>
    );
  };

  return (
    <Box id="tabSearch" sx={{ pb: 1, typography: 'body2' }}>
      <Box id="bubbleTitle" sx={{ position: 'sticky', top: 0, zIndex: 1, p: 1.5, pb: 0.5, bgcolor: 'background.paper', backgroundImage: 'var(--Paper-overlay)' }}>
        <TextField id="tabQuery" size="small" fullWidth autoComplete="off" placeholder="Search tabs" value={query}
          onChange={event => { setQuery(event.target.value); setHighlight(0); }} onKeyDown={onKeyDown}
          slotProps={{ htmlInput: { 'aria-label': 'Search tabs', spellCheck: false }, input: { startAdornment: <InputAdornment position="start"><Icon name="search" size={18} /></InputAdornment> } }} />
      </Box>
      {/* A press on the list leaves the keyboard in the field. */}
      <Box ref={list} role="listbox" aria-label="Search tabs" onMouseDown={event => event.preventDefault()}>
        {tabs.length > 0 && <Heading>{`Open tabs \u00b7 ${tabs.length}`}</Heading>}
        {tabs.map((item, index) => row(item, index))}
        {closed.length > 0 && <Heading>Recently closed</Heading>}
        {closed.map((item, index) => row(item, tabs.length + index))}
        {!rows.length && <Typography id="noTabs" variant="body2" color="text.secondary" sx={{ px: 2, py: 1 }}>No tabs match</Typography>}
      </Box>
    </Box>
  );
}
