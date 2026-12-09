import ApprovalYourMove from "@/components/approval/ApprovalYourMove";
import { timeOffApprovalOf } from "@/components/approval/timeOffApproval";

const LINES = {
  done: "Approved. Nothing else is needed.",
  returned: "Sent back.",
  declined: "Declined. The person who asked has been told.",
  cancelled: "This request is no longer waiting for approval.",
  asked: { head: "Answer as the department head, in the Approval Center.", default: "Decide it with the buttons below." },
  waiting: { head: "Waiting for the department head.", default: "Waiting for HR." },
};

/**
 * The "Your move" card of a leave, Offset, overtime or undertime request (#1523, #1524), shown only when its type is
 * Live. The answer is made where it always was (the Offset-or-Paid pick, the hours window and the confirm), so the
 * card has no buttons of its own and never asks twice.
 */
export default function TimeOffYourMove({ request }) {
  const target = timeOffApprovalOf(request);
  if (!target) return null;
  return (
    <ApprovalYourMove
      type={target.type}
      recordId={target.recordId}
      lines={LINES}
      movesAt={() => []}
      answerWord={{ approved: "Approved", declined: "Declined" }}
    />
  );
}
