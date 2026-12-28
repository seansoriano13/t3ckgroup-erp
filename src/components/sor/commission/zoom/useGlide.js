import { useEffect, useRef, useState } from "react";

/** Whether this person asked for less motion. */
const stillPlease = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Numbers on their way to `target`, over `ms`. For someone who asked for less motion, or farther than `farthest`, they are simply there. */
export function useGlide(target, ms, farthest = Infinity) {
  const [now, setNow] = useState(target);
  const shown = useRef(target);
  const key = target.join();
  useEffect(() => {
    const to = key.split(",").map(Number);
    const from = shown.current;
    if (from.join() === key) return undefined;
    const length = stillPlease() || to.some((v, i) => Math.abs(v - from[i]) > farthest) ? 0 : ms;
    let began = null;
    let request = requestAnimationFrame(function step(time) {
      began ??= time;
      const k = length ? Math.min(1, (time - began) / length) : 1;
      const eased = k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2;
      shown.current = k === 1 ? to : to.map((v, i) => from[i] + (v - from[i]) * eased);
      setNow(shown.current);
      if (k < 1) request = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(request);
  }, [key, ms, farthest]);
  return now;
}
