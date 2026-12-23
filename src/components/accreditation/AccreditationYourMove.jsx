import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import toast from "react-hot-toast";

import ReasonDialog from "@/components/accreditation/ReasonDialog";
import ApprovalYourMove from "@/components/approval/ApprovalYourMove";
import { refreshAfterAnswer } from "@/components/approval/afterAnswer";
import { approvalService } from "@/services/approvalService";

const TYPE = "accreditation";
const LINES = {
  done: "Approved. The certificate is issued.",
  returned: "Rejected.",
  declined: "Rejected. The supplier reads the reason on their link.",
  cancelled: "This application is no longer waiting for approval.",
  asked: { default: "Check the verdicts and papers, then approve or reject." },
  waiting: { default: "Waiting for an approver." },
};

/** The record window's "Your move" card for a Supplier Accreditation approval (#1550). */
export default function AccreditationYourMove({ id }) {
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const answer = useMutation({
    mutationFn: ({ verdict, reason }) =>
      approvalService.answer({ type: TYPE, recordId: id, step: "approve", answer: verdict, reason }),
    onError: (error) => toast.error(error.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: TYPE, recordId: id }),
  });
  const movesAt = (step, move) => [
    move("approve", Check, "Approve", "approve", "Issues the Certificate of Accreditation.", () =>
      answer.mutate({ verdict: "approved" }),
    ),
    move("reject", X, "Reject", "return", "Needs a reason. The supplier reads it.", () => setRejecting(true)),
  ];

  return (
    <>
      <ApprovalYourMove
        type={TYPE}
        recordId={id}
        busy={answer.isPending}
        lines={LINES}
        movesAt={movesAt}
        answerWord={{ approved: "Approved", declined: "Rejected" }}
      />
      <ReasonDialog
        open={rejecting}
        onOpenChange={setRejecting}
        title="Reject this application?"
        description="The supplier reads the reason on their link. This cannot be undone."
        label="Reason"
        confirmLabel="Reject"
        tone="destructive"
        onConfirm={(reason) => answer.mutate({ verdict: "declined", reason })}
      />
    </>
  );
}
