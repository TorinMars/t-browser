import { useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { SITE_ICON_HALO } from './SiteIcon.jsx';
import { iconSource, initialOf, isNewTab } from './model.mjs';

// The picture of a tab, in the strip and in tab search. A site without one (a missing favicon.ico loads nothing) shows the first letter instead,
// or a pinned tab would be empty.
export function TabIcon({ tab, privateWindow }) {
  const [broken, setBroken] = useState(null);
  if (tab.loading) return <CircularProgress size={14} thickness={5} sx={{ flex: 'none' }} />;
  const icon = iconSource(tab, privateWindow);
  if (icon && broken !== icon) return <Box component="img" src={icon} alt="" onError={() => setBroken(icon)} sx={{ width: 16, height: 16, flex: 'none', filter: SITE_ICON_HALO }} />;
  if (privateWindow && isNewTab(tab.url)) return <Box aria-hidden="true" className="privateTabIcon" sx={{ display: 'flex', flex: 'none', color: 'primary.main' }}><Icon name="mask" size={16} /></Box>;
  return <Box aria-hidden="true" sx={{ width: 16, height: 16, flex: 'none', borderRadius: '4px', bgcolor: 'action.selected', fontSize: 10, lineHeight: '16px', textAlign: 'center', color: 'text.secondary' }}>{initialOf(tab)}</Box>;
}
