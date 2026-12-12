import { useLocation } from "react-router";
import PageShell from "../../../components/ui/PageShell";
import PageLoading from "../../../components/ui/PageLoading";
import QueryError from "../../../components/ui/QueryError";
import { routeLabel } from "../../../lib/routeTitle";

// One line under each queue's title, so the queues no longer all read "Approval Center".
const DESCRIPTIONS = {
  "/approvals/all": "Everything waiting for your approval, in one list.",
  "/approvals/tasks": "Tasks waiting for your grade or your verification.",
  "/approvals/leaves": "Leave, Offset, overtime and undertime requests waiting for your decision.",
  "/approvals/meetings": "Activity requests waiting for your decision.",
  "/approvals/purchase-requests": "Purchase Requests waiting for your approval.",
  "/approvals/bid-decisions": "Bid Decisions waiting for your decision.",
  "/approvals/ipas": "IPAS sections waiting for your sign-off.",
  "/approvals/transmittals": "Transmittals waiting for you to check them.",
};

/** The queue's own name (the side menu's) and its one-line description. */
export function useQueueHeading() {
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, "");
  return { title: routeLabel(path), description: DESCRIPTIONS[path] };
}

/**
 * The Queue Page frame every Approval Center route shares, on PageShell: the
 * header, then the page's `toolbar` (level-2 views + filter bar) and body. The
 * sidebar already links each queue, so there is no level-1 tab strip here. The
 * bottom padding clears the selection bar. The title and description default to
 * the route's own, so each queue says which one it is.
 */
export function ApprovalCenterLayout({ title, description, headerActions, toolbar, children }) {
  const heading = useQueueHeading();
  return (
    <PageShell
      title={title ?? heading.title}
      description={description ?? heading.description}
      action={headerActions}
      className="pb-28"
      toolbar={toolbar}
    >
      {children}
    </PageShell>
  );
}

/** While a queue loads, its header stays on screen and the spinner sits in the body. */
export function ApprovalCenterLoading({ label }) {
  return (
    <ApprovalCenterLayout>
      <PageLoading label={label} className="min-h-[40vh]" />
    </ApprovalCenterLayout>
  );
}

/** A queue that could not load keeps its header; the error sits in the body. */
export function ApprovalCenterError({ message, onRetry }) {
  return (
    <ApprovalCenterLayout>
      <QueryError title={message} onRetry={onRetry} />
    </ApprovalCenterLayout>
  );
}
