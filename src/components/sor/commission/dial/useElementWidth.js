import { useCallback, useState } from "react";

/** The width an element really has, as `[ref, width]`. 0 until it is measured, and where nothing measures (tests). */
export function useElementWidth() {
  const [width, setWidth] = useState(0);
  const ref = useCallback((node) => {
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}
