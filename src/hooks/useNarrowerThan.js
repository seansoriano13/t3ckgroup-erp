import { useEffect, useState } from "react";

/**
 * True while the element at `ref` is narrower than `rem` root ems (the root font size is read on
 * every resize, so the laptop band's 15px root counts). False until the element has been
 * measured, and where there is no ResizeObserver, so tests and first paint keep the wide layout.
 */
export function useNarrowerThan(ref, rem) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const check = () => {
      const width = el.getBoundingClientRect().width;
      if (!width) return;
      const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setNarrow(width < rem * root);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, rem]);
  return narrow;
}
