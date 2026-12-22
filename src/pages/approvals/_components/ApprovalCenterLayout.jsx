import PageShell from "../../../components/ui/PageShell";
import PageLoading from "../../../components/ui/PageLoading";
import QueryError from "../../../components/ui/QueryError";
import { useQueueHeading } from "./useQueueHeading";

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
      <PageLoading label={label} className="min-h-[40svh]" />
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
