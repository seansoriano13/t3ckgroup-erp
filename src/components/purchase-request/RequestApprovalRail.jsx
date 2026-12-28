import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";

import MoveButton from "@/components/record/MoveButton";
import Spinner from "@/components/ui/Spinner";
import RecordWithRail from "@/components/record/RecordWithRail";
import YourMoveCard from "@/components/record/YourMoveCard";
import { CHROME } from "@/components/record/sectionChrome";
import { STATE } from "@/components/record/statePalette";
import { useMoveConfirm } from "@/components/record/useMoveConfirm";
import { APPROVAL_STATE } from "@/constants/purchaseRequest";
import { useAuth } from "@/context/AuthContext";
import { purchaseRequestService } from "@/services/purchaseRequestService";
import { formatDate } from "@/utils/formatDate.js";
import CanvassReasonDialog from "./CanvassReasonDialog";
import { approvalQueueKey, purchaseRequestKeys } from "./queryKeys";
import { refusal } from "./requestHooks";
import { useRequestApproval } from "./useRequestApproval";

const STEP = "approval";

/** The one line the card and the phone bar show: what happens next. */
function statusLine(state, canAnswer) {
  if (state === APPROVAL_STATE.APPROVED) return "Approved. Nothing else is needed.";
  if (state === APPROVAL_STATE.DECLINED) {
    return canAnswer ? "You declined it. You can still approve it." : "Declined. Buying it asks first.";
  }
  return canAnswer ? "Approve or decline this request." : "Waiting for an approver on the list.";
}

/** The step's one-line summary: who answered and when, and a decline's reason. */
function summaryLine({ state, by_name: by, at, reason }) {
  const who = by || "an approver";
  const when = at ? ` · ${formatDate(at)}` : "";
  if (state === APPROVAL_STATE.APPROVED) return `Approved by ${who}${when}`;
  if (state === APPROVAL_STATE.DECLINED) return `Declined by ${who}${when}${reason ? ` · ${reason}` : ""}`;
  return "Waiting for an approver on the list";
}

/**
 * Request approval (#1494, spec #1493) in the Purchase Request window, drawn like the other Purchasing
 * records (IPAS, Transmittal, Packing List): the request's body beside a "Your move" rail with one step,
 * Request approval. Approvers get Approve (asks first, like signing a section) and Decline (asks for a
 * reason); once answered they get the other one, so they can change their answer. Everyone else sees
 * "Next move" with where it stands. A request opened before approval existed has no state and no rail.
 * It never blocks buying.
 */
export default function RequestApprovalRail({ request, children }) {
  const requestId = request.id;
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data: approval, isLoading } = useRequestApproval(requestId);
  const [declining, setDeclining] = useState(false);
  const [failure, setFailure] = useState(null);

  const answer = useMutation({
    mutationFn: ({ state, reason }) => purchaseRequestService.answerApproval(requestId, state, reason),
    onSuccess: () => setFailure(null),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: purchaseRequestKeys.all(requestId) });
      // The Approval Center tab and the sidebar count read this list too.
      queryClient.invalidateQueries({ queryKey: approvalQueueKey });
    },
  });

  const name = [request.pr_number, request.title].filter(Boolean).join(" · ") || "this request";
  const { run, dialog } = useMoveConfirm({
    restate: () => `Approves ${name}. A yes covers every item on it, including ones added later.`,
    viewer: user?.name,
    origin: CHROME.CARD,
  });

  // The body waits for this answer: drawn first and wrapped in the rail after, it would start over and lose
  // what was just opened in it (the Canvass a link asks for).
  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!approval?.state) return children;

  const { state, can_answer: canAnswer } = approval;
  const approve = (from) =>
    answer.mutate(
      { state: APPROVAL_STATE.APPROVED, reason: null },
      { onError: (err) => setFailure({ key: "approve", origin: from?.origin ?? CHROME.CARD, message: refusal(err), dismiss: () => setFailure(null) }) },
    );

  const moves = [];
  if (canAnswer && state !== APPROVAL_STATE.APPROVED) {
    moves.push({
      key: "approve",
      section: STEP,
      kind: "approve",
      icon: Check,
      label: "Approve",
      verb: "Approve",
      confirm: true,
      hint: "Approves the whole request. The Requesters and the Buyer are told.",
      run: approve,
    });
  }
  if (canAnswer && state !== APPROVAL_STATE.DECLINED) {
    moves.push({
      key: "decline",
      section: STEP,
      kind: "return",
      icon: X,
      label: "Decline",
      hint: "Needs a reason. The Buyer can still buy; they are asked first.",
      run: () => setDeclining(true),
    });
  }

  const status = statusLine(state, canAnswer);
  const rail = (
    <YourMoveCard
      status={status}
      steps={[
        {
          key: STEP,
          title: "Request approval",
          summary: summaryLine(approval),
          state: state === APPROVAL_STATE.APPROVED ? STATE.DONE : STATE.CURRENT,
          needsMe: moves.length > 0,
          body: null,
          moves:
            moves.length > 0 ? (
              <ul className="space-y-3">
                {moves.map((move) => (
                  <MoveButton key={move.key} move={move} origin={CHROME.CARD} disabled={answer.isPending} busy={answer.isPending} failure={failure} onRun={run} />
                ))}
              </ul>
            ) : null,
        },
      ]}
    />
  );

  return (
    <>
      <RecordWithRail status={status} mine={moves.length > 0} rail={rail}>
        {children}
      </RecordWithRail>
      {dialog}
      <CanvassReasonDialog
        key={declining ? "open" : "shut"}
        open={declining}
        onOpenChange={setDeclining}
        crumbs={["Purchase Request", request.pr_number].filter(Boolean)}
        title="Decline this request?"
        intro="The Requesters and the Buyer are told, with your reason. Buying it is not blocked; the Buyer is asked first."
        label="Reason for declining"
        placeholder="e.g. We already have this in stock."
        confirmLabel="Decline"
        onSubmit={(reason) => answer.mutateAsync({ state: APPROVAL_STATE.DECLINED, reason })}
      />
    </>
  );
}
