import { useCallback, useEffect, useState } from "react";

/**
 * Keeps the last truthy `value` while a panel slides out, so it does not empty
 * in the first frame of the close. `value` falsy means closed.
 *
 * Call `release` from the panel's own `transitionend` (check `e.target ===
 * e.currentTarget`: the event bubbles from children). A timer clears it too,
 * because `transitionend` never fires when reduced motion or an interrupted
 * close skips the transition. Reopening mid-close cancels the timer and the
 * new value replaces the held one.
 */
export function useHeldValue(value, fallbackMs = 450) {
  const [held, setHeld] = useState(value || null);
  if (value && value !== held) setHeld(value);

  const release = useCallback(() => setHeld(null), []);

  useEffect(() => {
    if (value) return undefined;
    const id = setTimeout(release, fallbackMs);
    return () => clearTimeout(id);
  }, [value, release, fallbackMs]);

  return { held, release };
}
