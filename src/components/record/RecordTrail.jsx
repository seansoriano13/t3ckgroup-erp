import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useBlocker, useLocation, useNavigate, useNavigationType } from "react-router";

import ConfirmDialog from "@/components/ui/ConfirmDialog";
import {
  forgetRewritten,
  noteRewritten,
  pageAfterClose,
  pageUnder,
  recordIdentity,
  recordNameAt,
  unsavedWork,
  unstacked,
  watchUnsaved,
} from "@/utils/recordTrail";

// Mounted only while there is unsaved work: the router keeps one blocker at a time, and pages have their own.
function AskBeforeReplacing({ question }) {
  // Discard closes the dialog too. Resetting then would cancel a Back that has not landed yet.
  const discarded = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const from = recordIdentity(currentLocation);
    const to = recordIdentity(nextLocation);
    const block = Boolean(from && to && from !== to);
    if (block) discarded.current = false;
    return block;
  });
  return (
    <ConfirmDialog
      open={blocker.state === "blocked"}
      onOpenChange={(open) => !open && !discarded.current && blocker.reset?.()}
      title={question}
      description="What you entered will be lost."
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      tone="destructive"
      onConfirm={() => {
        discarded.current = true;
        blocker.proceed?.();
      }}
    />
  );
}

/**
 * ADR 0068, in one place for every way a record opens (a row, a link, a notification): when the
 * address moves from one record to another, the new history entry remembers the one it replaced,
 * and keeps remembering it while the new record changes tabs. Mounted once, beside the windows.
 */
export default function RecordTrail() {
  const location = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  window.__nav = navigate; // TEMP-BROWSER
  const question = useSyncExternalStore(watchUnsaved, unsavedWork);
  const last = useRef(location);
  // What the current history entry should carry, held here too: a page may rewrite its own address
  // before the state written for it has landed.
  const trail = useRef(location.state?.recordFrom ?? null);

  useEffect(() => forgetRewritten, []);

  useLayoutEffect(() => {
    const prev = last.current;
    last.current = location;
    if (prev === location) return;

    const id = recordIdentity(location);
    const before = recordIdentity(prev);
    const carried = location.state?.recordFrom ?? null;
    if (action === "REPLACE") noteRewritten(prev.key, location.key, id);

    if (action === "POP") {
      trail.current = carried;
      return;
    }
    if (!id) {
      // The second record was closed where it stood: go to the page under the first one.
      const closed = action === "REPLACE" && before && location.pathname === prev.pathname;
      const page = closed && trail.current ? pageAfterClose(location, trail.current.page) : null;
      trail.current = page ? null : carried;
      if (page) navigate(page, { replace: true });
      return;
    }
    if (action === "PUSH") {
      if (!before) trail.current = carried;
      else if (before !== id) {
        const page = trail.current?.page ?? pageUnder(prev);
        trail.current = { name: recordNameAt(prev.key), page, key: prev.key, id: before, steps: 1 };
      } else if (trail.current) {
        // The same record under a new address: Back has one more entry to pass.
        trail.current = { ...trail.current, steps: trail.current.steps + 1 };
      }
    }

    // Two records in one address would be two windows, whether or not the first has a name.
    const target = unstacked(location);
    const lost = trail.current && (carried?.key !== trail.current.key || carried?.steps !== trail.current.steps);
    if (lost || target) {
      navigate(target ?? { pathname: location.pathname, search: location.search, hash: location.hash }, {
        replace: true,
        state: trail.current ? { ...location.state, recordFrom: trail.current } : location.state,
      });
    }
  }, [location, action, navigate]);

  return question ? <AskBeforeReplacing question={question} /> : null;
}
