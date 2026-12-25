// The view of a bubble over a page (main/bubbles.js): page info, the bookmark bubble, tab search and the address suggestions. It talks to the main process only through
// window.tagentBrowser (main/bubble-preload.js), in the project's shared dark theme.
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../vendor/t-agent/scripts/h5-shell/PageTheme.jsx';
import { BubblePage } from './BubblePage.jsx';

createRoot(document.getElementById('root')).render(<PageTheme><BubblePage api={window.tagentBrowser} /></PageTheme>);
