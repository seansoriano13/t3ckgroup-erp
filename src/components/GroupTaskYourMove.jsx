import { Check, Star, X } from "lucide-react";

import ApprovalYourMove from "@/components/approval/ApprovalYourMove";
import { GROUP_TASK_TYPE } from "@/services/groupTaskApprovalEngine";

const LINES = {
  done: "Rated and verified. Nothing else is needed.",
  returned: "Sent back to its members.",
  cancelled: "This Group Task is no longer waiting for approval.",
  asked: { verify: "Verify this Group Task, or return it.", default: "Rate every member." },
  waiting: { verify: "Waiting for HR to verify.", default: "Waiting for the evaluator to rate." },
};

/**
 * The Group Task window's "Your move" card (#1522): the Evaluator's rating, then HR's verification. The moves use the
 * window's own handlers (the rating window, the verify button and the return form with its reason), so nothing is
 * asked twice.
 */
export default function GroupTaskYourMove({ task, enabled = true, busy, onRate, onVerify, onReturn }) {
  const movesAt = (step, move) =>
    step === "rate"
      ? [move("rate", Star, "Rate the members", "approve", "Opens the rating window. One answer grades every member and sends it to HR.", onRate)]
      : step === "verify"
        ? [
            move("verify", Check, "Verify", "approve", "Makes the ratings count.", onVerify),
            move("return", X, "Return", "return", "Needs a reason. It goes back to its members.", onReturn),
          ]
        : [];
  return <ApprovalYourMove type={GROUP_TASK_TYPE} recordId={task?.id} enabled={enabled} busy={busy} lines={LINES} movesAt={movesAt} />;
}
