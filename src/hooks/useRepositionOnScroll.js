import { useEffect, useRef } from "react";

/**
 * Keeps a floating panel next to its trigger while the page scrolls or resizes.
 * `reposition` runs at most once per animation frame however many events
 * arrive, and a pending frame is cancelled when the panel closes or unmounts.
 * Scroll is heard on every element (capture), so `ignoreScroll(event)` can skip
 * scrolls that happen inside the panel itself.
 */
export function useRepositionOnScroll(active, reposition, ignoreScroll) {
  const latest = useRef({ reposition, ignoreScroll });
  useEffect(() => {
    latest.current = { reposition, ignoreScroll };
  });

  useEffect(() => {
    if (!active) return undefined;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        latest.current.reposition();
      });
    };
    const onScroll = (e) => {
      if (latest.current.ignoreScroll?.(e)) return;
      schedule();
    };
    window.addEventListener("resize", schedule);
    // Capture, to catch scrolls on inner elements such as overflow-x-auto.
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", onScroll, true);
      cancelAnimationFrame(frame);
      frame = 0;
    };
  }, [active]);
}
