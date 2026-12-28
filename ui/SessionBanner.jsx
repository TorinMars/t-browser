import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import { bannerText } from './gate-model.mjs';

// The band above a page that an agent session has: who it is, the current step, Pause or Resume, and Take over or Hand back.
export function SessionBanner({ view, height, act, onPanel, visiting = false, requested = false }) {
  if (!view?.controlled) return null;
  return (
    <Paper id="sessionBanner" square elevation={2} role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, height, boxSizing: 'border-box', px: 2 }}>
      <Box sx={{ display: 'flex', flex: 'none', color: view.approval || view.crossing || requested ? 'warning.main' : 'primary.main' }}><Icon name="shield" size={20} /></Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" noWrap id="bannerText" title={bannerText(view, Infinity, { requested })}>{bannerText(view, undefined, { requested })}</Typography>
        {requested && !view.takenOver
          ? <Typography variant="caption" color="text.secondary" component="div" noWrap id="bannerStep">Take over to sign in or to pass a check, then hand back</Typography>
          : view.current && !view.takenOver && <Typography variant="caption" color="text.secondary" component="div" noWrap id="bannerStep">{view.current.text}</Typography>}
      </Box>
      {view.recording && (
        <Box id="bannerRecording" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flex: 'none', color: 'error.main' }}>
          <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'error.main' }} />
          <Typography variant="caption" color="error.main">Recording</Typography>
        </Box>
      )}
      {visiting && <Button size="small" id="sendBack" onClick={() => act('sendBack')}>Back to background</Button>}
      {view.takenOver
        ? <Button size="small" id="handBack" onClick={() => act('resume')}>Hand back</Button>
        : (
          <>
            {view.paused
              ? <Button size="small" id="resume" onClick={() => act('resume')}>Resume</Button>
              : <Button size="small" id="pause" onClick={() => act('pause')}>Pause</Button>}
            <Button size="small" id="takeOver" onClick={() => act('takeOver')}>Take over</Button>
          </>
        )}
      <IconButton size="small" id="bannerPanel" aria-label="Session panel" title="Session panel" onClick={onPanel}><Icon name="menu" size={18} /></IconButton>
    </Paper>
  );
}
