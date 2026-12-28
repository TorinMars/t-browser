import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import { whoIs, sessionRows, sessionRowTitle, decisionLabel, backgroundRows } from './gate-model.mjs';

export const PANEL_WIDTH = 360;

const Title = ({ children }) => <Typography variant="overline" color="text.secondary" component="h2" sx={{ px: 2, mt: 1, display: 'block' }}>{children}</Typography>;

// The mark before a session's state; the other states have none.
const STATE_COLOR = { running: 'success.main', waiting: 'warning.main' };
const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

// Two lines: the session's name, then its task, agent and state. The task gives way first, so the state is always readable.
function SessionLines({ row }) {
  const color = STATE_COLOR[row.state];
  return (
    <Box sx={{ flex: 1, minWidth: 0, py: 0.25 }}>
      <Box sx={{ display: 'flex', typography: 'body2' }}>
        <Box component="span" className="sessionName" translate={row.named ? 'no' : undefined} sx={CUT}>{row.name}</Box>
        {row.number > 0 && <Box component="span" className="sessionNumber" sx={{ flex: 'none', pl: 0.5 }}>{`(${row.number})`}</Box>}
      </Box>
      <Box className="sessionMeta" sx={{ display: 'flex', alignItems: 'center', typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>
        {row.task && <><Box component="span" className="sessionTask" translate="no" sx={CUT}>{row.task}</Box><Box component="span" sx={{ flex: 'none', px: 0.5 }}>·</Box></>}
        {row.agent && <><Box component="span" sx={{ flex: 'none' }}>{row.agent}</Box><Box component="span" sx={{ flex: 'none', px: 0.5 }}>·</Box></>}
        {color && <Box component="span" className="sessionMark" aria-hidden sx={{ flex: 'none', width: 8, height: 8, borderRadius: '50%', bgcolor: color, mr: 0.5 }} />}
        <Box component="span" className="sessionState" sx={{ flex: 'none', color: color || 'inherit' }}>{row.state}</Box>
        {row.used && <><Box component="span" sx={{ flex: 'none', px: 0.5 }}>·</Box><Box component="span" className="sessionUsed" sx={{ flex: 'none' }}>{row.used}</Box></>}
      </Box>
    </Box>
  );
}

// The tabs that sessions have in the background, the ones that wait for the person first. "Show" brings one into this window.
function Background({ tabs, act }) {
  const rows = backgroundRows(tabs);
  if (!rows.length) return null;
  return (
    <Box id="panelBackground">
      <Title>{`Background tabs · ${rows.length}`}</Title>
      {rows.map(row => {
        const color = STATE_COLOR[row.state];
        return (
          <Box key={row.tabId} className="background" data-tab={row.tabId} data-state={row.state} sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 2, pr: 1, py: 1, borderTop: 1, borderColor: 'divider' }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Box translate={row.named ? 'no' : undefined} sx={{ typography: 'body2', ...CUT }}>{row.name}</Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>
                {row.task && <><Box component="span" translate="no" sx={CUT}>{row.task}</Box><span>·</span></>}
                {color && <Box component="span" aria-hidden sx={{ flex: 'none', width: 8, height: 8, borderRadius: '50%', bgcolor: color }} />}
                <Box component="span" className="sessionState" sx={{ flex: 'none', color: color || 'inherit' }}>{row.state === 'waiting' ? 'Waiting for you' : row.state}</Box>
              </Box>
              <Box translate="no" sx={{ typography: 'caption', color: 'text.secondary', ...CUT }}>{row.page}</Box>
            </Box>
            <Button size="small" className="showTab" variant={row.state === 'waiting' ? 'outlined' : 'text'} sx={{ flex: 'none' }} onClick={() => act('show', { tabId: row.tabId })}>Show</Button>
          </Box>
        );
      })}
    </Box>
  );
}

// The person's own tab: hand it to one of the live sessions (the extension's side panel, state A1).
function HandOver({ view, act, ask }) {
  const [sessions, setSessions] = useState(null);
  const [free, setFree] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let current = true;
    setSessions(null);
    ask('sessions').then(answer => { if (!current) return; if (answer?.ok) setSessions(answer.sessions); else { setSessions([]); setProblem(answer?.message || 'The sessions could not be read'); } });
    return () => { current = false; };
  }, [ask, view?.tabId]);
  if (!view) return <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>Not connected to T-Agent.</Typography>;
  if (view.local) return <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>This tab has opened a file on this computer, so it stays yours. To hand a page to a session, open it in a new tab.</Typography>;
  if (!view.handable) return <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>Only web pages can be handed to a session.</Typography>;
  return (
    <Box>
      <Typography variant="body2" sx={{ px: 2, py: 1 }}>This is your tab. No session can use it.</Typography>
      <Title>Hand this page to a session</Title>
      <Box component="label" sx={{ display: 'flex', alignItems: 'center', px: 2, minHeight: 44 }}>
        <Typography variant="body2" sx={{ flex: 1 }}>Act without asking</Typography>
        <Switch id="handFree" checked={free} onChange={event => setFree(event.target.checked)} />
      </Box>
      {sessions === null && <Typography variant="body2" color="text.secondary" sx={{ px: 2 }}>Loading sessions…</Typography>}
      {sessions && !sessions.length && <Typography variant="body2" color="text.secondary" sx={{ px: 2 }}>{problem || 'No live session on this computer'}</Typography>}
      <List dense>
        {sessionRows(sessions || []).map(row => (
          <ListItemButton key={row.key} className="handOver" data-key={row.key} title={sessionRowTitle(row)} onClick={() => act('handOver', { key: row.key, mode: free ? 'free' : 'ask' }).then(answer => { if (answer && !answer.ok) setProblem(answer.message); })}>
            <SessionLines row={row} />
          </ListItemButton>
        ))}
      </List>
      {problem && sessions?.length ? <Typography variant="body2" color="error.main" sx={{ px: 2 }}>{problem}</Typography> : null}
    </Box>
  );
}

function Controlled({ view, act }) {
  return (
    <Box>
      <Box sx={{ px: 2, py: 1 }}>
        <Typography variant="subtitle1" id="panelSession" noWrap title={whoIs(view.session, Infinity)}>{whoIs(view.session)}</Typography>
        <Typography variant="body2" color="text.secondary">{view.takenOver ? 'You have control' : view.paused ? 'Paused' : view.state === 'working' ? 'Working' : view.state === 'waiting' ? 'Waiting for you' : 'Idle'}</Typography>
        {view.recording && <Typography variant="body2" color="text.secondary" id="panelRecording">This tab is being recorded: what you do on the page is sent to the session. Take back ends the recording.</Typography>}
        {view.handover && <Typography variant="body2" color="text.secondary">{`Sites: ${view.handover.sites.map(site => site.label).join(', ')}`}</Typography>}
        {view.handover && (
          <Box component="label" sx={{ display: 'flex', alignItems: 'center', minHeight: 44 }}>
            <Typography variant="body2" sx={{ flex: 1 }}>Act without asking</Typography>
            <Switch id="panelFree" checked={view.handover.mode === 'free'} onChange={event => act('mode', { mode: event.target.checked ? 'free' : 'ask' })} />
          </Box>
        )}
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, px: 2 }}>
        {view.paused || view.takenOver
          ? <Button id="panelResume" variant="outlined" size="small" onClick={() => act('resume')}>{view.takenOver ? 'Hand back' : 'Resume'}</Button>
          : <Button id="panelStop" variant="outlined" size="small" onClick={() => act('pause')}>Stop</Button>}
        <Button id="takeBack" variant="outlined" size="small" color="error" onClick={() => act('takeBack')}>Take back</Button>
        {view.paused && <Button id="interrupt" size="small" onClick={() => act('interrupt')}>Interrupt the session</Button>}
      </Box>
      <Title>This session's tabs</Title>
      <List dense id="panelTabs">
        {view.tabs.map(tab => (
          <ListItemButton key={tab.id} selected={tab.id === view.tabId} onClick={() => act('show', { tabId: tab.id })}>
            <ListItemText primary={<span translate="no">{tab.title || tab.url}</span>} />
          </ListItemButton>
        ))}
      </List>
      <Title>Recent steps</Title>
      <Box component="ul" id="panelSteps" sx={{ m: 0, px: 2, listStyle: 'none' }}>
        {view.steps.map(step => <Box component="li" key={step.seq} data-state={step.state} sx={{ typography: 'body2', py: 0.5, color: step.state === 'done' ? 'text.primary' : 'text.secondary' }}>{step.text}</Box>)}
      </Box>
      {view.decisions.length > 0 && (
        <>
          <Title>Decisions today</Title>
          <Box component="ul" id="panelDecisions" sx={{ m: 0, px: 2, listStyle: 'none' }}>
            {view.decisions.slice(0, 10).map(item => (
              <Box component="li" key={`${item.at}-${item.text}`} sx={{ display: 'flex', gap: 1, typography: 'body2', py: 0.5 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>{item.text}</Box>
                <Box sx={{ color: 'text.secondary', flex: 'none' }}>{decisionLabel(item.result)}</Box>
              </Box>
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}

// The slide-over panel beside the page (a persistent drawer; main/overlay.js takes the same width from the page).
export function SessionPanel({ open, view, top, act, ask, onClose, background }) {
  return (
    <Drawer id="sessionPanel" variant="persistent" anchor="right" open={open} transitionDuration={0} slotProps={{ paper: { sx: { width: PANEL_WIDTH, top, height: `calc(100% - ${top}px)`, boxSizing: 'border-box' } } }}>
      {open && (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', height: 48, flex: 'none', pl: 2, pr: 1 }}>
            <Typography variant="h6" component="h1" sx={{ flex: 1 }}>T-Agent</Typography>
            <IconButton size="small" id="panelClose" aria-label="Close panel" title="Close panel" onClick={onClose}><Icon name="close" size={18} /></IconButton>
          </Box>
          <Background tabs={background} act={act} />
          {view?.controlled ? <Controlled view={view} act={act} /> : <HandOver view={view} act={act} ask={ask} />}
        </>
      )}
    </Drawer>
  );
}
