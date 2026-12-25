import Box from '@mui/material/Box';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { suggestionLabel } from './model.mjs';
import { SiteImage } from './SiteIcon.jsx';

// The rows of the address field's list: bookmarks and history, then the search engine's.
const ROW_ICONS = { bookmark: 'star', history: 'clockCircle', search: 'search' };

export function SuggestionRows({ items, highlight, onPick, onHover }) {
  return (
    <Box id="suggestions" role="listbox" onMouseDown={event => event.preventDefault()} sx={{ py: 1, typography: 'body2' }}>
      {items.map((item, index) => (
        <Box key={`${item.kind}-${item.url}`} role="option" aria-selected={index === highlight} className={`suggestion ${item.kind}${index === highlight ? ' highlight' : ''}`}
          // Picked at the press, not the click: the press takes the focus from the address field, which closes the list before the release.
          onMouseDown={event => { if (event.button === 0) onPick(item); }} onMouseMove={() => { if (index !== highlight) onHover(index); }}
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, height: 40, cursor: 'pointer', bgcolor: index === highlight ? 'action.selected' : 'transparent' }}>
          <Box sx={{ display: 'flex', color: 'text.secondary', flex: 'none' }}><SiteImage icon={item.icon} fallback={<Icon name={ROW_ICONS[item.kind] || 'search'} size={16} />} /></Box>
          <Box className="suggestionTitle" translate="no" sx={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 'none', maxWidth: item.kind === 'search' ? '100%' : '45%' }}>{suggestionLabel(item)}</Box>
          {item.kind !== 'search' && <Box className="suggestionUrl" translate="no" sx={{ fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{item.url}</Box>}
        </Box>
      ))}
    </Box>
  );
}
