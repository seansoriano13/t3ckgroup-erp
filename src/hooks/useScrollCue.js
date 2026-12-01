import { useCallback, useEffect, useState } from 'react';

const NONE = { left: false, right: false, overflows: false, barX: 0, barY: 0 };

function measure(el, enabled) {
  if (!enabled) return { ...NONE, overflows: el.scrollWidth > el.clientWidth + 1 };
  return {
    left: el.scrollLeft > 1,
    right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
    overflows: el.scrollWidth > el.clientWidth + 1,
    // What the box's border and scrollbars take, so an overlay can stay off them.
    barX: el.offsetWidth - el.clientWidth,
    barY: el.offsetHeight - el.clientHeight,
  };
}

/**
 * Which sides of a sideways-scrolling box still have content off-screen.
 * Returns [cue, update]; call `update` after a change that neither scrolls nor
 * resizes the content, such as the end of a transform animation.
 * With `enabled: false` only `overflows` is tracked; the rest stays off, so
 * scrolling never re-renders the caller.
 */
export function useScrollCue(ref, { enabled = true } = {}) {
  const [cue, setCue] = useState(NONE);
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = measure(el, enabled);
    setCue((prev) => (Object.keys(next).every((k) => prev[k] === next[k]) ? prev : next));
  }, [ref, enabled]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    update();
    if (enabled) el.addEventListener('scroll', update, { passive: true });
    let ro;
    let mo;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
      let child = null;
      const watchChild = () => {
        if (el.firstElementChild === child) return;
        if (child) ro.unobserve?.(child);
        child = el.firstElementChild;
        if (child) ro.observe(child);
      };
      watchChild();
      // The content can be swapped for a new element (the Gantt's range slide).
      if (enabled && typeof MutationObserver !== 'undefined') {
        mo = new MutationObserver(() => {
          watchChild();
          update();
        });
        mo.observe(el, { childList: true });
      }
    }
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [ref, enabled, update]);

  return [cue, update];
}
