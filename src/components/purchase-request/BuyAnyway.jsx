import { useState } from "react";

import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { OVER_REQUEST_MODAL } from "./stacking";
import { useRequestApproval } from "./RequestApproval";

/**
 * #1496 (spec #1493): the question asked before an item is marked Purchased on a request that is
 * waiting or declined, or null when nothing is asked (approved, no state, or not read yet).
 * `approval` is `purchase_request_approval`'s answer.
 */
export function buyAnywayQuestion(approval) {
  if (approval?.state === "waiting") return "This request isn't approved yet. Buy anyway?";
  if (approval?.state === "declined") {
    const who = approval.by_name || "An approver";
    const why = approval.reason ? `: ${approval.reason}` : "";
    return `${who} declined this request${why}. Buy anyway?`;
  }
  return null;
}

/**
 * Wraps every action that can mark an item Purchased. `guard(go)` runs `go` at once on an approved
 * request, or after "Buy anyway" on a waiting or declined one; Cancel changes nothing. Render
 * `dialog` once. The server records the approval state itself, so this only asks.
 */
export function useBuyAnyway(requestId) {
  const { data: approval } = useRequestApproval(requestId);
  const question = buyAnywayQuestion(approval);
  const [pending, setPending] = useState(null);

  const guard = (go) => {
    if (question) setPending(() => go);
    else go();
  };

  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onOpenChange={(open) => !open && setPending(null)}
      title="Buy anyway?"
      description={question ?? ""}
      confirmLabel="Buy anyway"
      cancelLabel="Cancel"
      className={OVER_REQUEST_MODAL}
      onConfirm={() => {
        const go = pending;
        setPending(null);
        go?.();
      }}
    />
  );
  return { guard, dialog };
}
