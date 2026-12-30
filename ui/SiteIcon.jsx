import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { iconHostGroups } from './model.mjs';

// A thin light outline around a site's icon, so that a dark one (GitHub's black mark) shows on the dark chrome; light and coloured ones look
// nearly the same. Every <img> of a site's icon takes it (native menus draw theirs themselves).
export const SITE_ICON_HALO = 'drop-shadow(0 0 1px rgba(255, 255, 255, 0.9))';

// A stored site icon (main/site-icons.js) in a place of `box` px, drawn `size` px large; `fallback` when there is none or it cannot be drawn.
export function SiteImage({ icon, size = 16, box = size, fallback, sx }) {
  const [broken, setBroken] = useState(null);
  if (!icon || broken === icon) return fallback;
  return (
    <Box aria-hidden="true" className="siteIcon" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: box, height: box, flex: 'none', ...sx }}>
      <Box component="img" src={icon} alt="" onError={() => setBroken(icon)} sx={{ width: size, height: size, filter: SITE_ICON_HALO }} />
    </Box>
  );
}

// The icons of the sites of a list: { [host]: data address }. One request for the list, asked again when its hosts or the stored icons change.
export function useSiteIcons(api, urls) {
  const key = JSON.stringify(iconHostGroups(urls));
  const [icons, setIcons] = useState({});
  useEffect(() => {
    let current = true;
    const groups = JSON.parse(key);
    const ask = () => {
      if (!api.icons || !groups.length) return;
      Promise.all(groups.map(hosts => api.icons.get(hosts)))
        .then(answers => { if (current) setIcons(Object.assign({}, ...answers)); }).catch(() => {});
    };
    ask();
    const stop = api.data?.on('icons', ask);
    return () => { current = false; stop?.(); };
  }, [api, key]);
  return icons;
}
