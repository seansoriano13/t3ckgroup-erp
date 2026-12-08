import { useQuery } from "@tanstack/react-query";
import { Check, X } from "lucide-react";

import MoveButton from "@/components/record/MoveButton";
import YourMoveCard from "@/components/record/YourMoveCard";
import { CHROME } from "@/components/record/sectionChrome";
import { STATE } from "@/components/record/statePalette";
import { approvalRecordKey } from "@/components/approval/approvalKeys";
import { approvalService } from "@/services/approvalService";
import { formatDate } from "@/utils/formatDate.js";

const ANSWER_WORD = { approved: "Done", returned: "Returned" };

/** The one line saying what happens next, from the Approval's own state. */
function statusLine(approval) {
  const step = approval.steps?.[(approval.current_step ?? 1) - 1];
  if (approval.state === "approved") return "Graded and verified. Nothing else is needed.";
  if (approval.state === "returned") return "Sent back to the person who logged it.";
  if (approval.state === "cancelled") return "This task is no longer waiting for approval.";
  if (approval.can_answer) return step?.key === "verify" ? "Verify this task, or return it." : "Grade this task, or return it.";
  return step?.key === "verify" ? "Waiting for HR to verify." : "Waiting for the head to grade.";
}

/** A step's one-line summary: who answered, when, and why. */
function summary(step, approval) {
  const answer = (approval.answers || []).filter((a) => a.step === step.key && !a.cleared_at).at(-1);
  if (!answer) return approval.state === "waiting" && approval.steps[(approval.current_step ?? 1) - 1]?.key === step.key ? "Waiting" : "Not reached yet";
  const grade = answer.detail?.grade ? ` · grade ${answer.detail.grade}` : "";
  const when = answer.at ? ` · ${formatDate(answer.at)}` : "";
  const why = answer.reason ? ` · ${answer.reason}` : "";
  return `${ANSWER_WORD[answer.answer] ?? answer.answer} by ${answer.by_name || "an approver"}${grade}${when}${why}`;
}

/**
 * The task window's "Your move" card (#1521), drawn like the IPAS and Purchase Request ones. It shows when the
 * task type is Live and the task has an Approval: the head's Grade, then HR's verification, who answered and why,
 * and the moves the viewer may make. The moves use the window's own handlers, so the grade and the remarks are
 * picked where they always were and the card never asks twice. It renders nothing when the type is Off or Silent.
 *
 * `onGrade`, `onReturn`, `onVerify` are the window's handlers; `gradeReady` says a grade is picked.
 */
export default function TaskYourMove({ task, enabled, gradeReady, busy, onGrade, onReturn, onVerify }) {
  const { data: mode } = useQuery({
    queryKey: ["approval-mode", "task"],
    queryFn: () => approvalService.mode("task"),
    enabled,
    staleTime: 60_000,
  });
  const live = enabled && mode === "live";
  const { data: approval } = useQuery({
    queryKey: approvalRecordKey("task", task?.id),
    queryFn: () => approvalService.forRecord("task", task.id),
    enabled: live && !!task?.id,
  });

  if (!live || !approval?.steps?.length) return null;

  const current = approval.steps[(approval.current_step ?? 1) - 1];
  const asked = approval.can_answer && approval.state === "waiting";
  const move = (key, icon, label, kind, hint, run, disabled = false) => ({ key, icon, label, kind, hint, run, disabled, section: current?.key });
  const moves = [];
  if (asked && current?.key === "grade") {
    moves.push(move("grade", Check, "Approve with the grade picked", "approve", gradeReady ? "Saves the grade and sends it to HR." : "Pick a grade (1 to 5) below first.", onGrade, !gradeReady));
    moves.push(move("return", X, "Return", "return", "Needs remarks in the timeline. The person who logged it is told.", onReturn));
  } else if (asked && current?.key === "verify") {
    moves.push(move("verify", Check, "Verify", "approve", "Makes the head's grade count.", onVerify));
    moves.push(move("return", X, "Return", "return", "Needs remarks in the timeline. It goes back to the person who logged it.", onReturn));
  }

  const steps = approval.steps.map((step, i) => {
    const answered = (approval.answers || []).some((a) => a.step === step.key && !a.cleared_at && a.answer === "approved");
    const isCurrent = approval.state === "waiting" && i + 1 === approval.current_step;
    const mine = asked && isCurrent && moves.length > 0;
    return {
      key: step.key,
      title: step.word,
      summary: summary(step, approval),
      state: answered ? STATE.DONE : isCurrent ? STATE.CURRENT : STATE.WAITING,
      needsMe: mine,
      body: null,
      moves: mine ? (
        <ul className="space-y-3">
          {moves.map((m) => (
            <MoveButton key={m.key} move={m} origin={CHROME.CARD} disabled={busy || m.disabled} busy={busy} onRun={() => m.run()} />
          ))}
        </ul>
      ) : null,
    };
  });

  return <YourMoveCard status={statusLine(approval)} steps={steps} />;
}
