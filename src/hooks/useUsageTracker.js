import { useEffect, useRef } from "react";
import { startUsageTracking } from "../services/usageService";

/**
 * Counts the pages a signed-in person opens, by plain page name, and sends them in batches (#1609).
 * Nothing is written per click or per page change: see src/lib/usageBatcher.js.
 */
export function useUsageTracker(pathname, signedIn) {
  const tracker = useRef(null);

  useEffect(() => {
    if (!signedIn) return undefined;
    const started = startUsageTracking();
    tracker.current = started;
    return () => {
      started.stop();
      tracker.current = null;
    };
  }, [signedIn]);

  useEffect(() => {
    if (signedIn) tracker.current?.visit(pathname);
  }, [pathname, signedIn]);
}
