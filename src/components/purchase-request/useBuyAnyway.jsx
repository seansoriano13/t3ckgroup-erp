import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { OVER_REQUEST_MODAL } from "./stacking";
import { APPROVAL_STATE, isNotApproved } from "@/constants/purchaseRequest";
import { purchaseRequestService } from "@/services/purchaseRequestService";
import { purchaseRequestKeys } from "./queryKeys";
import { useRequestApproval } from "./useRequestApproval";

/**
 * #1496 (spec #1493): the question asked before an item is marked Purchased on a request that is
 * waiting or declined, or null when nothing is asked (approved, no state, or not read yet).
 * `approval` is `purchase_request_approval`'s answer.
 */
export function buyAnywayQuestion(approval) {
  if (!isNotApproved(approval?.state)) return null;
  if (approval.state === APPROVAL_STATE.WAITING) return "This request isn't approved yet. Buy anyway?";
  const who = approval.by_name || "An approver";
  const why = approval.reason ? `: ${approval.reason}` : "";
  return `${who} declined this request${why}. Buy anyway?`;
}

/**
 * Wraps every action that can mark an item Purchased. `guard(go)` runs `go` at once on an approved
 * request, or after "Buy anyway" on a waiting or declined one; Cancel changes nothing. If the approval
 * has not been read yet, `guard` reads it first and then asks, rather than skipping the question. Render
 * `dialog` once. The server records the approval state itself, so this only asks.
 */
export function useBuyAnyway(requestId) {
  const queryClient = useQueryClient();
  const { data: approval } = useRequestApproval(requestId);
  const [asked, setAsked] = useState(null);
  const [pending, setPending] = useState(null);
  const question = buyAnywayQuestion(approval) ?? asked;

  const guard = async (go) => {
    let q = buyAnywayQuestion(approval);
    if (approval === undefined && requestId) {
      try {
        const read = await queryClient.fetchQuery({
          queryKey: purchaseRequestKeys.approval(requestId),
          queryFn: () => purchaseRequestService.getApproval(requestId),
        });
        q = buyAnywayQuestion(read);
      } catch {
        q = null; // the read failed: never block buying, the server still records the state
      }
    }
    if (q) {
      setAsked(q);
      setPending(() => go);
    } else go();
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
