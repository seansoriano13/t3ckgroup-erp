import { useEffect, useRef, useState } from "react";
import { mixFrames } from "./dialGeometry";

/** Whether this person asked for less motion. */
export const stillPlease = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const holds = (frame, target) => ["parts", "departments"].every((k) => Object.keys(target[k]).every((id) => frame[k][id]));

/** The dial on its way to `target`: turns there over `ms`, or is simply there for someone who asked for less motion. */
export function useMovingFrame(target, ms = 700) {
  const [frame, setFrame] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    if (shown.current === target) return undefined;
    const from = shown.current;
    const length = stillPlease() ? 0 : ms;
    let began = null;
    let request = requestAnimationFrame(function step(now) {
      began ??= now;
      const k = length ? Math.min(1, (now - began) / length) : 1;
      shown.current = mixFrames(from, target, 1 - (1 - k) ** 4);
      setFrame(shown.current);
      if (k < 1) request = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(request);
  }, [target, ms]);
  // A part that was just added has no place in the old frame yet.
  return holds(frame, target) ? frame : mixFrames(frame, target, 0);
}
