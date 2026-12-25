import { useEffect, useState } from "react";
import { useIsFetching } from "@tanstack/react-query";
import { useLocation, useNavigation } from "react-router";
import { cn } from "@/lib/utils";
import { useWindowLoadsPending } from "@/lib/lazyWindow";

// A page that opens faster than this shows no bar at all.
const SHOW_AFTER_MS = 200;
// How long the page must have nothing left to load before it counts as done. A page often
// asks for more once its first answer lands; this keeps the bar from finishing in between.
const SETTLE_MS = 120;
// The full bar, then its fade.
const FINISH_MS = 300;

// Reads that have nothing to show yet. A quiet refresh of data already on screen is not counted.
const isFirstRead = (query) => query.state.data === undefined;

/**
 * The thin bar along the top of the window while a page is on the way: from the click, through
 * the page's own code download, until the data it opened with has arrived. It also shows while a
 * window's code downloads on its first open (src/lib/lazyWindow.js).
 */
export default function RouteProgress() {
  const location = useLocation();
  const isNavigating = useNavigation().state !== "idle";
  const reads = useIsFetching({ predicate: isFirstRead });
  const windowLoads = useWindowLoadsPending();
  const [settledKey, setSettledKey] = useState(null);
  const [isShown, setIsShown] = useState(false);

  const isBusy = isNavigating || reads > 0 || windowLoads > 0;
  const isLoading = isNavigating || windowLoads > 0 || settledKey !== location.key;

  useEffect(() => {
    if (isBusy) return undefined;
    const id = setTimeout(() => setSettledKey(location.key), SETTLE_MS);
    return () => clearTimeout(id);
  }, [isBusy, location.key]);

  useEffect(() => {
    const id = setTimeout(() => setIsShown(isLoading), isLoading ? SHOW_AFTER_MS : FINISH_MS);
    return () => clearTimeout(id);
  }, [isLoading]);

  if (!isShown) return null;
  return (
    <div role="progressbar" aria-label="Loading page" className="pointer-events-none fixed inset-x-0 top-0 z-toast h-[3px] overflow-hidden">
      <div
        className={cn(
          "h-full origin-left bg-foreground",
          isLoading ? "route-progress" : "opacity-0 transition-opacity delay-100 duration-200",
        )}
      />
    </div>
  );
}
