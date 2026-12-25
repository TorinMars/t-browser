import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import GlobalStyles from '@mui/material/GlobalStyles';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Paper from '@mui/material/Paper';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import { SiteIcon } from './PageShell.jsx';
import { moveHighlight, suggestionLabel } from './model.mjs';
import { letterOf } from './internal-model.mjs';
import './browser-icons.jsx';
import { PrivateTheme, PRIVATE } from './private-theme.jsx';

// tagent-browser://newtab: a search field with the address field's suggestions and navigation, and the most visited sites. Nothing else, and
// nothing from the network. The keyboard stays in the address field, as before.
const ICONS = { bookmark: 'star', history: 'clockCircle', search: 'search' };

function SearchField({ api, engine, maxWidth = 560, fill }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState([]);
  const [highlight, setHighlight] = useState(-1);
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    let current = true;
    if (composing) return undefined;
    if (!text.trim()) { setRows([]); return undefined; }
    const timer = setTimeout(() => { api.newtab.suggest(text.trim()).then(list => { if (current) { setRows(list); setHighlight(-1); } }).catch(() => {}); }, 150);
    return () => { current = false; clearTimeout(timer); };
  }, [api, text, composing]);
  const go = value => { if (value.trim()) api.newtab.go(value).catch(() => {}); setRows([]); };
  const label = engine ? `Search ${engine} or enter address` : 'Search or enter address';
  return (
    <Box sx={{ position: 'relative', width: '100%', maxWidth }}>
      <Paper component="form" id="newTabSearch" onSubmit={event => { event.preventDefault(); go(highlight >= 0 && rows[highlight] ? rows[highlight].url : text); }}
        variant="outlined" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, height: 48, px: 2, borderRadius: '24px', ...(fill && { bgcolor: fill, borderColor: 'transparent' }), '&:focus-within': { borderColor: 'primary.main' } }}>
        <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name="search" size={20} /></Box>
        <InputBase id="newTabText" value={text} placeholder={label} inputProps={{ 'aria-label': label, spellCheck: false, autoComplete: 'off' }} sx={{ flex: 1, fontSize: 16 }}
          onChange={event => setText(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return; }
            if (event.key === 'Escape') setRows([]);
            else if (rows.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setHighlight(current => moveHighlight(current, rows.length, event.key === 'ArrowDown' ? 1 : -1)); }
          }} />
      </Paper>
      {rows.length > 0 && (
        <Paper id="newTabSuggestions" role="listbox" elevation={8} sx={{ position: 'absolute', top: 56, left: 0, right: 0, zIndex: 3, py: 1 }}>
          {rows.map((item, index) => (
            <Box key={`${item.kind}-${item.url}`} role="option" aria-selected={index === highlight} className={`suggestion ${item.kind}`} onClick={() => go(item.url)}
              sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, height: 40, cursor: 'pointer', bgcolor: index === highlight ? 'action.selected' : 'transparent', '&:hover': { bgcolor: 'action.hover' } }}>
              <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name={ICONS[item.kind] || 'search'} size={16} /></Box>
              <Box translate="no" sx={{ flex: 1, minWidth: 0, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{suggestionLabel(item)}</Box>
            </Box>
          ))}
        </Paper>
      )}
    </Box>
  );
}

const Card = ({ title, children, sx }) => (
  <Box sx={{ p: 2, borderRadius: 1, bgcolor: PRIVATE.card, ...sx }}>
    <Box component="h2" sx={{ m: 0, mb: 0.5, fontSize: 14, fontWeight: 600 }}>{title}</Box>
    <Box sx={{ color: 'text.secondary', fontSize: 14, lineHeight: '20px' }}>{children}</Box>
  </Box>
);
const Lines = ({ items }) => items.map(item => <div key={item}>{item}</div>);

// The New Tab page of a private window: the search field and what such a window keeps and does not. No tiles.
function PrivateNewTab({ api, engine }) {
  return (
    <PrivateTheme on>
      <GlobalStyles styles={{ 'html, body': { background: `${PRIVATE.page} !important` } }} />
      <Box id="privateNewTab" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minHeight: '100vh', boxSizing: 'border-box', gap: 3, px: 3, py: 6, bgcolor: PRIVATE.page, color: 'text.primary' }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, textAlign: 'center', maxWidth: 560 }}>
          <Box sx={{ display: 'flex', color: 'primary.main' }}><Icon name="mask" size={48} /></Box>
          <Box component="h1" sx={{ m: 0, fontSize: 24, fontWeight: 600 }}>Private window</Box>
          <Box sx={{ color: 'text.secondary', fontSize: 14 }}>Pages you open here are not kept in history. Cookies and site data are removed when you close the last private window.</Box>
        </Box>
        <SearchField api={api} engine={engine} maxWidth={640} fill={PRIVATE.bar} />
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5, width: '100%', maxWidth: 640 }}>
          <Card title="Not kept"><Lines items={['The history of the pages you open', 'Cookies and site data', 'The tabs of this window']} /></Card>
          <Card title="Kept"><Lines items={['Files you download', 'Bookmarks you add']} /></Card>
          <Card title="Still visible to others" sx={{ gridColumn: '1 / -1', mt: 1.5 }}>The websites you visit, and your network provider or employer, can still see what you do.</Card>
          <Box sx={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 2, p: 2, borderRadius: 1, bgcolor: PRIVATE.card }}>
            <Box sx={{ display: 'flex', flex: 'none', color: 'primary.main' }}><Icon name="agentsOff" size={24} /></Box>
            <Card title="Agents and extensions are off here" sx={{ p: 0 }}>Agent sessions cannot see or use the tabs of this window, and extensions do not run in it.</Card>
          </Box>
        </Box>
      </Box>
    </PrivateTheme>
  );
}

export function NewTab({ api }) {
  const [state, setState] = useState(null);
  const load = useCallback(() => api.newtab.state().then(setState).catch(() => setState({ tiles: [], engine: '' })), [api]);
  useEffect(() => {
    load();
    // A tab that was left open shows the current sites when it is looked at again.
    document.addEventListener('visibilitychange', load);
    return () => document.removeEventListener('visibilitychange', load);
  }, [load]);
  if (state?.private) return <PrivateNewTab api={api} engine={state.engine} />;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, px: 3, pt: '18vh' }}>
      <SearchField api={api} engine={state ? state.engine : ''} />
      {state && state.tiles.length > 0 && (
        <Box id="tiles" sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', width: 472, gap: 1 }}>
          {state.tiles.map(tile => (
            <Box key={tile.host} className="tile" data-host={tile.host} sx={{ position: 'relative', '&:hover .tileRemove, &:focus-within .tileRemove': { opacity: 1 } }}>
              <ButtonBase component="a" href={tile.url} title={tile.url} sx={{ display: 'flex', flexDirection: 'column', gap: 1, width: 112, height: 104, borderRadius: 2, color: 'inherit', '&:hover': { bgcolor: 'action.hover' } }}>
                <SiteIcon icon={tile.icon} text={letterOf(tile.title, tile.url)} size={32} box={48} sx={{ borderRadius: '50%', bgcolor: 'action.selected' }} />
                <Box className="tileTitle" translate="no" sx={{ width: 96, fontSize: 12, textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tile.title}</Box>
              </ButtonBase>
              <IconButton className="tileRemove" size="small" aria-label="Remove this site" title="Remove this site" onClick={() => api.newtab.remove(tile.host).then(setState).catch(() => {})} sx={{ position: 'absolute', top: 0, right: 0, opacity: 0, width: 28, height: 28 }}>
                <Icon name="close" size={14} />
              </IconButton>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
