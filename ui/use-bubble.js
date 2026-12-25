import { useCallback, useEffect, useRef, useState } from 'react';

// The bubble over the page that hangs from a button (main/bubbles.js): pressing the button opens it, pressing it again closes it, and the button
// looks pressed while it is open.
export function useBubble(api, kind) {
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false); // at the press: the press itself takes the focus from the bubble, which closes it
  useEffect(() => api.page.on('bubble', payload => setOpen(payload.kind === kind)), [api, kind]);
  const show = useCallback((element, options) => {
    if (!element) return;
    const box = element.getBoundingClientRect();
    api.bubble.open(kind, { x: box.x, y: box.y, width: box.width, height: box.height }, options).catch(() => {});
  }, [api, kind]);
  return {
    open,
    show,
    props: {
      'aria-expanded': open,
      onPointerDown: () => { wasOpen.current = open; },
      onClick: event => {
        const closing = event.detail > 0 && wasOpen.current;
        wasOpen.current = false;
        if (closing) api.bubble.close('anchor').catch(() => {}); else show(event.currentTarget);
      },
    },
  };
}
