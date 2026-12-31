import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import Paper from '@mui/material/Paper';
import { Icon } from '../vendor/t-agent/scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { SiteImage } from './SiteIcon.jsx';

// The tree of a folder of the bookmarks bar ("The folder tree" in docs/design/browser-app-bubbles.md): cascading columns in a view that covers
// the window below the bar (main/bubbles.js, kind bookmarkTree; the data is main/bookmark-tree.js). A press beside the columns is a click outside.
// The main process decides when it closes; this page says where the pointer is.
export const COLUMN = 260;
export const ROW = 26;
const PAD = 4;
const DIVIDER = 9;
const EDGE = 4;
const REST_MS = 150; // the pointer rests on a folder before its column opens
const SWITCH_MS = 300; // and longer before another replaces an open one, so that a slant way to it is forgiven
const REPORT_MS = 100;

const heightOf = column => PAD * 2 + Math.max(column.rows.length, column.folder ? 1 : 0) * ROW + (column.folder ? ROW + DIVIDER : 0);

// Where each column goes: the first under its button, each next one beside its folder's row, to the left when there is no room on the right.
export function placeColumns(columns, left, width, height) {
  const out = [];
  let step = 1;
  columns.forEach((column, at) => {
    const natural = heightOf(column);
    if (!at) {
      out.push({ x: Math.max(0, Math.min(left, width - COLUMN - EDGE)), y: 0, height: Math.max(0, Math.min(natural, height - EDGE)) });
      return;
    }
    const parent = out[at - 1];
    const fits = side => (side > 0 ? parent.x + 2 * COLUMN <= width : parent.x - COLUMN >= 0);
    if (!fits(step) && fits(-step)) step = -step;
    const x = fits(step) ? parent.x + step * COLUMN : Math.max(0, width - COLUMN);
    const tall = Math.max(0, Math.min(natural, height - EDGE));
    out.push({ x, y: Math.max(0, Math.min(column.top - PAD, height - EDGE - tall)), height: tall });
  });
  return out;
}

const useViewSize = () => {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const onResize = () => setSize(read());
    window.addEventListener('resize', onResize);
    onResize();
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
};

const LABEL = { minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' };
const ITEM = {
  display: 'flex', width: '100%', height: ROW, flex: 'none', gap: 1, px: 1.25, justifyContent: 'flex-start', fontSize: 12, fontFamily: 'inherit',
  '&:hover, &.Mui-focusVisible, &:focus, &[aria-expanded="true"]': { bgcolor: 'action.selected' },
};

export function BookmarkTree({ api, data, opening }) {
  const size = useViewSize();
  const [path, setPath] = useState([]); // the open folders: { id, top }
  const timer = useRef(null);
  const reported = useRef({ where: '', at: 0 });
  const columns = useRef([]);
  const enterChild = useRef(false); // opened by the keyboard: its first row gets the focus

  // The first report shows the view; the columns take their places by themselves.
  useLayoutEffect(() => { api.bubble.size(opening, 1); }, [api, opening]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { if (data.keys) columns.current[0]?.querySelector('[role="menuitem"]:not([disabled])')?.focus(); }, [data.keys, opening]);

  // The columns: the tree's own rows, then those of each open folder that is still there.
  const list = [{ rows: data.rows, folder: data.folder }];
  for (const step of path) {
    const node = list[list.length - 1].rows.find(row => row.id === step.id && row.kind === 'folder');
    if (!node) break;
    list.push({ rows: node.children, folder: { id: node.id, count: node.count }, top: step.top });
  }
  const places = placeColumns(list, data.left, size.width, size.height);

  useEffect(() => {
    if (!enterChild.current) return;
    enterChild.current = false;
    columns.current[list.length - 1]?.querySelector('[role="menuitem"]:not([disabled])')?.focus();
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  const report = where => {
    const last = reported.current;
    const now = Date.now();
    if (last.where === where && (where === 'gone' || now - last.at < REPORT_MS)) return;
    reported.current = { where, at: now };
    api.tree.pointer(where).catch(() => {});
  };
  useEffect(() => {
    const gone = () => report('gone');
    document.documentElement.addEventListener('mouseleave', gone);
    return () => document.documentElement.removeEventListener('mouseleave', gone);
  });

  // The open folders up to column `level`, then `node` when it is one.
  const openAt = (level, node, element) => setPath(current => [...current.slice(0, level), ...(node ? [{ id: node.id, top: element.getBoundingClientRect().top }] : [])]);
  const rest = (level, node, element) => {
    clearTimeout(timer.current);
    const folder = node?.kind === 'folder' ? node : null;
    const deeper = path.length > level;
    if (folder && path[level]?.id === folder.id) { // its column is open: only those beyond it close
      if (path.length > level + 1) timer.current = setTimeout(() => setPath(current => current.slice(0, level + 1)), SWITCH_MS);
      return;
    }
    if (!folder && !deeper) return;
    timer.current = setTimeout(() => openAt(level, folder, element), deeper ? SWITCH_MS : REST_MS);
  };

  const choose = (event, level, node) => {
    if (node.kind === 'folder') { clearTimeout(timer.current); enterChild.current = event.detail === 0; openAt(level, node, event.currentTarget); return; }
    api.tree.open(node.id, event.metaKey || event.ctrlKey).catch(() => {});
  };
  const menu = (event, id) => {
    event.preventDefault();
    api.menus.bookmarkItem(id, { x: event.clientX, y: event.clientY }).catch(() => {});
  };

  const keys = (event, level) => {
    const items = [...event.currentTarget.querySelectorAll('[role="menuitem"]:not([disabled])')];
    const at = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
      items[(next + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowRight') {
      const node = list[level].rows.find(row => row.id === document.activeElement?.dataset.id);
      if (node?.kind !== 'folder') return;
      event.preventDefault();
      enterChild.current = true;
      openAt(level, node, document.activeElement);
    } else if (event.key === 'ArrowLeft' && level) {
      event.preventDefault();
      const parent = columns.current[level - 1]?.querySelector(`[data-id="${CSS.escape(path[level - 1].id)}"]`);
      setPath(current => current.slice(0, level - 1));
      parent?.focus();
    }
  };

  return (
    <Box id="bookmarkTree" onMouseMove={event => report(event.target.closest('.treeColumn') ? 'column' : 'outside')}
      onMouseDown={event => { if (event.target === event.currentTarget) api.bubble.close('outside'); }}
      onContextMenu={event => event.preventDefault()}
      sx={{ position: 'fixed', inset: 0, overflow: 'hidden', userSelect: 'none', color: 'text.primary', fontFamily: theme => theme.typography.fontFamily }}>
      {list.map((column, level) => (
        <Paper key={column.folder?.id || 'more'} ref={node => { columns.current[level] = node; }} className="treeColumn" role="menu" elevation={8} data-level={level}
          onMouseEnter={() => clearTimeout(timer.current)} onKeyDown={event => keys(event, level)}
          sx={{
            position: 'absolute', left: places[level].x, top: places[level].y, width: COLUMN, height: places[level].height, boxSizing: 'border-box', py: `${PAD}px`,
            display: 'flex', flexDirection: 'column', overflowX: 'hidden', overflowY: 'auto', borderRadius: level ? '8px' : '0 0 8px 8px', boxShadow: '0 3px 10px 1px rgba(0,0,0,0.5)',
          }}>
          {column.folder && (
            <>
              <ButtonBase className="treeAll" role="menuitem" tabIndex={-1} disabled={!column.folder.count} onMouseEnter={event => rest(level, null, event.currentTarget)}
                onClick={() => api.tree.openAll(column.folder.id)} sx={{ ...ITEM, '&.Mui-disabled': { color: 'text.disabled' } }}>
                <Box component="span" sx={LABEL}>{`Open All (${column.folder.count})`}</Box>
              </ButtonBase>
              <Divider sx={{ my: `${(DIVIDER - 1) / 2}px`, flex: 'none' }} />
            </>
          )}
          {column.rows.map(node => (
            <ButtonBase key={node.id} className={`treeRow ${node.kind}`} data-id={node.id} role="menuitem" tabIndex={-1} title={node.kind === 'folder' ? node.title : `${node.title}\n${node.url}`} translate="no"
              aria-haspopup={node.kind === 'folder' ? 'true' : undefined} aria-expanded={node.kind === 'folder' ? path[level]?.id === node.id : undefined}
              onMouseEnter={event => rest(level, node, event.currentTarget)}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
              onClick={event => choose(event, level, node)}
              onAuxClick={event => { if (event.button === 1 && node.kind !== 'folder') { event.preventDefault(); api.tree.open(node.id, true); } }}
              onContextMenu={event => menu(event, node.id)} sx={ITEM}>
              <Box component="span" sx={{ display: 'flex', flex: 'none', width: 14, justifyContent: 'center' }}>
                {node.kind === 'folder' ? <Icon name="folder" size={14} /> : <SiteImage icon={data.icons[node.icon] || null} size={14} fallback={<Icon name="star" size={14} />} />}
              </Box>
              <Box component="span" className="treeTitle" sx={LABEL}>{node.title || node.url}</Box>
              {node.kind === 'folder' && <Box component="span" className="chevron" sx={{ display: 'flex', flex: 'none', color: 'text.secondary', transform: 'rotate(-90deg)' }}><Icon name="chevronDown" size={12} /></Box>}
            </ButtonBase>
          ))}
          {column.folder && !column.rows.length && <Box className="treeEmpty" sx={{ height: ROW, flex: 'none', display: 'flex', alignItems: 'center', px: 1.25, fontSize: 12, color: 'text.disabled' }}>(empty)</Box>}
        </Paper>
      ))}
    </Box>
  );
}
