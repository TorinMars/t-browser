import GlobalStyles from '@mui/material/GlobalStyles';
import { ThemeProvider } from '@mui/material/styles';

// The colours of a private window ("Private windows" in docs/design/browser-app-private.md): its tab strip, its toolbar with the active tab,
// the address field with the page behind, the cards of its New Tab page and its accent.
export const PRIVATE = Object.freeze({
  strip: '#2a1b3d', bar: '#32224a', page: '#1c1229', card: '#2a1b3d', accent: '#b39ddb', chip: 'rgba(179, 157, 219, 0.24)',
});

const tinted = outer => ({
  ...outer,
  palette: {
    ...outer.palette,
    primary: { ...outer.palette.primary, main: PRIVATE.accent, light: PRIVATE.accent, dark: PRIVATE.accent, contrastText: PRIVATE.page },
    background: { ...outer.palette.background, default: PRIVATE.strip, paper: PRIVATE.bar },
  },
});

// The dark theme lightens raised surfaces with a white layer, which would wash the tint out.
const FLAT = {
  '.MuiPaper-root': { backgroundImage: 'none !important' },
  '.tab.active': { backgroundImage: 'none !important' },
  '#toolbar .MuiPaper-outlined': { backgroundColor: `${PRIVATE.page} !important` },
};

// `on: false` passes the page's theme through (the tree stays the same).
const same = outer => outer;
export function PrivateTheme({ on, children }) {
  return (
    <ThemeProvider theme={on ? tinted : same}>
      {on && <GlobalStyles styles={FLAT} />}
      {children}
    </ThemeProvider>
  );
}
