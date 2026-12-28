import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useBlocker, useLocation, useNavigate, useNavigationType } from "react-router";

import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { pageUnder, recordIdentity, recordNameAt, unsavedWork, unstacked, watchUnsaved } from "@/utils/recordTrail";

// Mounted only while there is unsaved work: the router keeps one blocker at a time, and pages have their own.
function AskBeforeReplacing({ what }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const from = recordIdentity(currentLocation);
    const to = recordIdentity(nextLocation);
    return Boolean(from && to && from !== to);
  });
  return (
    <ConfirmDialog
      open={blocker.state === "blocked"}
      onOpenChange={(open) => !open && blocker.reset?.()}
      title={`Discard this ${what}?`}
      description="What you entered will be lost."
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      tone="destructive"
      onConfirm={() => blocker.proceed?.()}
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
  const what = useSyncExternalStore(watchUnsaved, unsavedWork);
  const last = useRef(location);
  // What the current history entry should carry, held here too: a page may rewrite its own address
  // before the state written for it has landed.
  const trail = useRef(location.state?.recordFrom ?? null);

  useLayoutEffect(() => {
    const prev = last.current;
    last.current = location;
    if (prev === location) return;

    const id = recordIdentity(location);
    const before = recordIdentity(prev);
    const prevName = before ? recordNameAt(prev.key) : null;
    const carried = location.state?.recordFrom ?? null;
    let target = null;

    if (action === "POP" || !id) {
      trail.current = carried;
      return;
    }
    if (action === "PUSH") {
      const replaced = prevName && before !== id;
      trail.current = replaced ? { name: prevName, page: trail.current?.page ?? pageUnder(prev) } : carried;
      if (replaced) target = unstacked(location);
    }
    if (trail.current && (!carried || target)) {
      navigate(target ?? { pathname: location.pathname, search: location.search, hash: location.hash }, {
        replace: true,
        state: { ...location.state, recordFrom: trail.current },
      });
    }
  }, [location, action, navigate]);

  return what ? <AskBeforeReplacing what={what} /> : null;
}
