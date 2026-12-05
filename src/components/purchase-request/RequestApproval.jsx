import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { APPROVAL_STATE } from "@/constants/purchaseRequest";
import { purchaseRequestService } from "@/services/purchaseRequestService";
import { formatDate } from "@/utils/formatDate.js";
import { purchaseRequestKeys } from "./queryKeys";
import { refusal } from "./requestHooks";

/** The request's approval, read by `purchase_request_approval` (#1494). */
export function useRequestApproval(requestId) {
  return useQuery({
    queryKey: purchaseRequestKeys.approval(requestId),
    queryFn: () => purchaseRequestService.getApproval(requestId),
    enabled: Boolean(requestId),
  });
}

/**
 * The approval section (#1494, spec #1493): "Waiting for approval", "Approved by <name> · <date>" or
 * "Declined by <name> · <date>" with the reason. Request approvers see Approve and Decline (Decline asks
 * for a reason); once they have answered they see the other button, so they can change their answer.
 * A request opened before approval existed has no state and shows nothing. It never blocks buying.
 */
export default function RequestApproval({ requestId }) {
  const queryClient = useQueryClient();
  const { data: approval } = useRequestApproval(requestId);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");

  const answer = useMutation({
    mutationFn: ({ answer: a, reason: r }) => purchaseRequestService.answerApproval(requestId, a, r),
    onSuccess: () => {
      setDeclining(false);
      setReason("");
    },
    onError: (err) => toast.error(refusal(err)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: purchaseRequestKeys.all(requestId) }),
  });

  if (!approval?.state) return null;

  const { state, by_name: by, at, reason: why, can_answer: canAnswer } = approval;
  const when = at ? formatDate(at) : "";
  const headline =
    state === APPROVAL_STATE.APPROVED
      ? `Approved by ${by || "an approver"}${when ? ` · ${when}` : ""}`
      : state === APPROVAL_STATE.DECLINED
        ? `Declined by ${by || "an approver"}${when ? ` · ${when}` : ""}`
        : "Waiting for approval";

  return (
    <section aria-label="Approval" className="rounded-2xl border border-border bg-muted/20 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-sm font-medium">{headline}</p>
        {canAnswer && !declining && (
          <div className="flex shrink-0 gap-2">
            {state !== APPROVAL_STATE.APPROVED && (
              <Button type="button" size="sm" disabled={answer.isPending} onClick={() => answer.mutate({ answer: APPROVAL_STATE.APPROVED, reason: null })}>
                Approve
              </Button>
            )}
            {state !== APPROVAL_STATE.DECLINED && (
              <Button type="button" size="sm" variant="outline" disabled={answer.isPending} onClick={() => setDeclining(true)}>
                Decline
              </Button>
            )}
          </div>
        )}
      </div>
      {state === APPROVAL_STATE.DECLINED && why && <p className="mt-1 text-sm text-muted-foreground">{why}</p>}
      {canAnswer && declining && (
        <div className="mt-2 flex flex-col gap-2">
          <Textarea aria-label="Reason for declining" placeholder="Why are you declining? The Buyer and Requesters will see this." value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={answer.isPending || !reason.trim()}
              onClick={() => answer.mutate({ answer: APPROVAL_STATE.DECLINED, reason: reason.trim() })}
            >
              Send decline
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDeclining(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
