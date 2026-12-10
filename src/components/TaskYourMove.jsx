import { Check, X } from "lucide-react";

import ApprovalYourMove from "@/components/approval/ApprovalYourMove";

const LINES = {
  done: "Graded and verified. Nothing else is needed.",
  returned: "Sent back to the person who logged it.",
  cancelled: "This task is no longer waiting for approval.",
  asked: { verify: "Verify this task, or return it.", default: "Grade this task, or return it." },
  waiting: { verify: "Waiting for HR to verify.", default: "Waiting for the head to grade." },
};

/**
 * The task window's "Your move" card (#1521): the head's Grade, then HR's verification. The moves use the window's own
 * handlers, so the card never asks twice.
 *
 * `gradeWork` is the grade picker and the remarks, drawn inside the Grade step above its buttons. `onGrade`,
 * `onReturn`, `onVerify` are the window's handlers; `gradeReady` says a grade is picked.
 */
export default function TaskYourMove({ task, enabled, gradeReady, gradeWork, busy, onGrade, onReturn, onVerify }) {
  const movesAt = (step, move) =>
    step === "grade"
      ? [
          move("grade", Check, "Approve with the grade picked", "approve", gradeReady ? "Saves the grade and sends it to HR." : "Pick a grade (1 to 5) first.", onGrade, !gradeReady),
          move("return", X, "Return", "return", "Needs remarks. The person who logged it is told.", onReturn),
        ]
      : step === "verify"
        ? [
            move("verify", Check, "Verify", "approve", "Makes the head's grade count.", onVerify),
            move("return", X, "Return", "return", "Needs remarks in the timeline. It goes back to the person who logged it.", onReturn),
          ]
        : [];
  return (
    <ApprovalYourMove
      type="task"
      recordId={task?.id}
      enabled={enabled}
      busy={busy}
      lines={LINES}
      movesAt={movesAt}
      bodyAt={(step) => (step === "grade" ? gradeWork : null)}
      detailOf={(answer) => (answer.detail?.grade ? ` · grade ${answer.detail.grade}` : "")}
    />
  );
}
