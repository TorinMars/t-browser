import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { fittingCount, iconFor } from './model.mjs';
import { SiteImage, useSiteIcons } from './SiteIcon.jsx';

// The bookmarks bar (Cmd+Shift+B): the bookmarks and folders of the "Bookmarks bar" folder (api.bookmarks.bar()), asked again whenever the data changes.
// A bookmark opens in the tab in front (a middle click opens a new tab). A folder, the items that do not fit ("»") and "Other bookmarks" at the
// right end open a tree over the page as soon as the pointer is on them (main/bubbles.js, kind bookmarkTree; this page only says which button the
// pointer is on). The right click menu is a native menu of the main process (main/bookmark-menus.js); a deletion from it runs at once and the bar
// offers Undo.
const ITEM = { height: 24, minWidth: 0, maxWidth: 160, px: 1, fontSize: 12, flex: 'none', gap: 0.5, whiteSpace: 'nowrap', textTransform: 'none' };
const GAP = 4;
const UNDO_MS = 8000;

const rectOf = element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; };

export function BookmarksBar({ api, activeId, height }) {
  const [items, setItems] = useState([]);
  const [fit, setFit] = useState(Infinity); // how many items fit
  const [deleted, setDeleted] = useState(null); // { ids, title }
  const row = useRef(null);
  const load = useCallback(() => api.bookmarks.bar().then(setItems).catch(() => setItems([])), [api]);
  useEffect(() => { load(); return api.data.on('bookmarks', load); }, [api, load]);
  const icons = useSiteIcons(api, items.map(item => item.url).filter(Boolean));
  useEffect(() => api.page.on('bookmarkDeleted', setDeleted), [api]);
  useEffect(() => {
    if (!deleted) return undefined;
    const timer = setTimeout(() => setDeleted(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [deleted]);

  useLayoutEffect(() => {
    const box = row.current;
    const measure = () => setFit(fittingCount([...box.querySelectorAll('.bookmark')].map(node => node.offsetWidth), box.clientWidth, GAP));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [items]);

  // The folder whose tree is open ('more' for the "»" button), and no tree when the bar goes away.
  const [tree, setTree] = useState(null);
  useEffect(() => api.page.on('bubble', payload => setTree(payload.kind === 'bookmarkTree' ? payload.source : null)), [api]);
  const treeOpen = useRef(false);
  treeOpen.current = tree !== null;
  useEffect(() => () => { api.bubble.treeLeave(true).catch(() => {}); }, [api]);
  // A press anywhere else in this window closes it (a press over the page is the tree view's own).
  useEffect(() => {
    if (tree === null) return undefined;
    const press = event => { if (!event.target.closest?.('[data-tree-anchor]')) api.bubble.close('outside').catch(() => {}); };
    document.addEventListener('pointerdown', press, true);
    return () => document.removeEventListener('pointerdown', press, true);
  }, [api, tree]);
  // The props of a button with a tree; `source` says of what.
  const anchor = (source, key) => ({
    'data-tree-anchor': true,
    'aria-haspopup': 'true',
    'aria-expanded': tree === key,
    onPointerEnter: event => { if (event.pointerType !== 'touch') api.bubble.treeEnter(source, rectOf(event.currentTarget), 'hover').catch(() => {}); },
    onPointerLeave: () => { api.bubble.treeLeave(false).catch(() => {}); },
    onClick: event => { api.bubble.treeEnter(source, rectOf(event.currentTarget), event.detail === 0 ? 'keys' : 'click').catch(() => {}); },
  });
  // The pointer on a bookmark of the bar closes a tree.
  const plain = { onPointerEnter: () => { api.bubble.treeLeave(true).catch(() => {}); } };

  const open = (event, item) => {
    if (event.metaKey || event.ctrlKey) api.tabs.create(item.url);
    else if (activeId !== null) api.tabs.navigate(activeId, item.url);
  };
  const menu = (event, id) => {
    event.preventDefault();
    event.stopPropagation();
    if (treeOpen.current) api.bubble.close('button').catch(() => {});
    api.bubble.treeLeave(false).catch(() => {}); // a tree about to open stays shut
    api.menus.bookmarkItem(id, { x: Math.round(event.clientX), y: Math.round(event.clientY) });
  };
  const hidden = items.slice(fit);
  return (
    <Paper id="bookmarks" square elevation={4} onContextMenu={event => menu(event, null)} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, height, boxSizing: 'border-box', px: 1, overflow: 'hidden', borderTop: 1, borderColor: 'divider' }}>
      <Box ref={row} sx={{ display: 'flex', alignItems: 'center', gap: `${GAP}px`, flex: 1, minWidth: 0, overflow: 'hidden' }}>
        {items.length
          ? items.map((item, at) => (
            <Button key={item.id} className={item.kind === 'folder' ? 'bookmark folder' : 'bookmark'} data-id={item.id} size="small" color="inherit" title={item.kind === 'folder' ? undefined : item.url /* a folder's tooltip would lie over its tree */}
              {...(item.kind === 'folder' ? anchor({ folder: item.id }, item.id) : { ...plain, onClick: event => open(event, item) })} onContextMenu={event => menu(event, item.id)}
              onAuxClick={event => { if (event.button === 1 && item.kind !== 'folder') { event.preventDefault(); api.tabs.create(item.url); } }}
              sx={{ ...ITEM, ...(at >= fit && { visibility: 'hidden' }), '&[aria-expanded="true"]': { bgcolor: 'action.selected' } }} tabIndex={at >= fit ? -1 : 0}>
              {item.kind === 'folder'
                ? <Icon name="folder" size={14} />
                : <SiteImage icon={iconFor(icons, item.url)} size={14} fallback={<Icon name="star" size={14} />} />}
              <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.title || item.url}</Box>
            </Button>
          ))
          : <Box className="bookmarksHint" sx={{ color: 'text.secondary', fontSize: 12, px: 1 }}>Bookmarks you add are shown here</Box>}
      </Box>
      {hidden.length > 0 && (
        <IconButton id="moreBookmarks" size="small" aria-label="More bookmarks" title="More bookmarks" {...anchor({ ids: hidden.map(item => item.id) }, 'more')} sx={{ width: 24, height: 24, flex: 'none', '&[aria-expanded="true"]': { bgcolor: 'action.selected' } }}>
          <Icon name="moreItems" size={12} />
        </IconButton>
      )}
      {deleted && (
        <Button id="undoDelete" size="small" color="primary" title={deleted.title} onClick={() => { api.bookmarks.restore(deleted.ids); setDeleted(null); }} sx={ITEM}>
          <Box component="span">Undo delete</Box>
        </Button>
      )}
      <Button id="otherBookmarks" size="small" color="inherit" {...anchor({ folder: 'other' }, 'other')} sx={{ ...ITEM, borderLeft: 1, borderColor: 'divider', borderRadius: 0, '&[aria-expanded="true"]': { bgcolor: 'action.selected' } }}>
        <Icon name="folder" size={14} />
        <Box component="span">Other bookmarks</Box>
      </Button>
    </Paper>
  );
}
