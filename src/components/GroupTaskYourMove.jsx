import { useQuery } from "@tanstack/react-query";
import { Check, Star, X } from "lucide-react";

import MoveButton from "@/components/record/MoveButton";
import YourMoveCard from "@/components/record/YourMoveCard";
import { CHROME } from "@/components/record/sectionChrome";
import { STATE } from "@/components/record/statePalette";
import { approvalModeKey, approvalRecordKey } from "@/components/approval/approvalKeys";
import { approvalService } from "@/services/approvalService";
import { GROUP_TASK_TYPE } from "@/services/groupTaskApprovalEngine";
import { formatDate } from "@/utils/formatDate.js";

const ANSWER_WORD = { approved: "Done", returned: "Returned" };

/** The one line saying what happens next, from the Approval's own state. */
function statusLine(approval) {
  const step = approval.steps?.[(approval.current_step ?? 1) - 1];
  if (approval.state === "approved") return "Rated and verified. Nothing else is needed.";
  if (approval.state === "returned") return "Sent back to its members.";
  if (approval.state === "cancelled") return "This Group Task is no longer waiting for approval.";
  if (approval.can_answer) return step?.key === "verify" ? "Verify this Group Task, or return it." : "Rate every member.";
  return step?.key === "verify" ? "Waiting for HR to verify." : "Waiting for the evaluator to rate.";
}

/** A step's one-line summary: who answered, when, and why. */
function summary(step, approval) {
  const answer = (approval.answers || []).filter((a) => a.step === step.key && !a.cleared_at).at(-1);
  if (!answer) return approval.state === "waiting" && approval.steps[(approval.current_step ?? 1) - 1]?.key === step.key ? "Waiting" : "Not reached yet";
  const when = answer.at ? ` · ${formatDate(answer.at)}` : "";
  const why = answer.reason ? ` · ${answer.reason}` : "";
  return `${ANSWER_WORD[answer.answer] ?? answer.answer} by ${answer.by_name || "an approver"}${when}${why}`;
}

/**
 * The Group Task window's "Your move" card (#1522), drawn like the Task and IPAS ones. It shows when the type is
 * Live and the Group Task has an Approval: the Evaluator's rating, then HR's verification, who answered and why,
 * and the moves the viewer may make. The moves use the window's own handlers (the rating window, the verify button
 * and the return form with its reason), so nothing is asked twice. It renders nothing when the type is Off or Silent.
 */
export default function GroupTaskYourMove({ task, enabled = true, busy, onRate, onVerify, onReturn }) {
  const { data: mode } = useQuery({
    queryKey: approvalModeKey(GROUP_TASK_TYPE),
    queryFn: () => approvalService.mode(GROUP_TASK_TYPE),
    enabled,
    staleTime: 60_000,
  });
  const live = enabled && mode === "live";
  const { data: approval } = useQuery({
    queryKey: approvalRecordKey(GROUP_TASK_TYPE, task?.id),
    queryFn: () => approvalService.forRecord(GROUP_TASK_TYPE, task.id),
    enabled: live && !!task?.id,
  });

  if (!live || !approval?.steps?.length) return null;

  const current = approval.steps[(approval.current_step ?? 1) - 1];
  const asked = approval.can_answer && approval.state === "waiting";
  const move = (key, icon, label, kind, hint, run) => ({ key, icon, label, kind, hint, run, disabled: false, section: current?.key });
  const moves = [];
  if (asked && current?.key === "rate") {
    moves.push(move("rate", Star, "Rate the members", "approve", "Opens the rating window. One answer grades every member and sends it to HR.", onRate));
  } else if (asked && current?.key === "verify") {
    moves.push(move("verify", Check, "Verify", "approve", "Makes the ratings count.", onVerify));
    moves.push(move("return", X, "Return", "return", "Needs a reason. It goes back to its members.", onReturn));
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
