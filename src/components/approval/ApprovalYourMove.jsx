import MoveButton from "@/components/record/MoveButton";
import YourMoveCard from "@/components/record/YourMoveCard";
import { CHROME } from "@/components/record/sectionChrome";
import { STATE } from "@/components/record/statePalette";
import { useRecordApproval } from "@/components/approval/useRecordApproval";
import { formatDate } from "@/utils/formatDate.js";

const DEFAULT_ANSWER_WORD = { approved: "Done", returned: "Returned" };

/** The approvals that stand on a step, and how many it needs: a step of two people is done at the second. */
function countOf(step, approval) {
  const given = (approval.answers || []).filter((a) => a.step === step.key && !a.cleared_at && a.answer === "approved").length;
  const needed = step.people_needed ?? 1;
  const waiting = approval.state === "waiting" && given < needed;
  return { given: waiting ? given : Math.min(given, needed), needed, done: given > 0 && !waiting };
}

/** A step's one-line summary: who answered, when, and why. */
function summary(step, approval, { answerWord, detailOf }) {
  const answer = (approval.answers || []).filter((a) => a.step === step.key && !a.cleared_at).at(-1);
  if (!answer) return approval.state === "waiting" && approval.steps[(approval.current_step ?? 1) - 1]?.key === step.key ? "Waiting" : "Not reached yet";
  const detail = detailOf?.(answer) ?? "";
  const when = answer.at ? ` · ${formatDate(answer.at)}` : "";
  const why = answer.reason ? ` · ${answer.reason}` : "";
  return `${answerWord[answer.answer] ?? answer.answer} by ${answer.by_name || "an approver"}${detail}${when}${why}`;
}

/**
 * The one "Your move" card an Approval type draws in its record's window (#1521, #1522, #1523, #1524), drawn like the
 * IPAS and Purchase Request ones. It shows when the type is Live and the record has an Approval: each step, who
 * answered and why, and the moves the viewer may make. It renders nothing when the type is Off or Silent.
 *
 * The type supplies only what is its own: `lines` (the status line for a finished Approval, `done`, `returned`,
 * `cancelled`, and for an open one `asked` and `waiting`, each keyed by step), `movesAt(current, move)` which
 * returns the moves the viewer has at that step (using the window's own handlers, so nothing is asked twice),
 * `answerWord` for the answers' names and `detailOf(answer)` for a suffix such as a grade. `bodyAt(stepKey)` is
 * optional: the work the viewer does at the step they are asked at (a grade picker), drawn above its moves.
 */
export default function ApprovalYourMove({ type, recordId, enabled = true, busy, lines, movesAt, answerWord = DEFAULT_ANSWER_WORD, detailOf, bodyAt }) {
  const { approval, shows, askedStep } = useRecordApproval(type, recordId, enabled);

  if (!shows) return null;

  const current = approval.steps[(approval.current_step ?? 1) - 1];
  const asked = !!askedStep;
  const move = (key, icon, label, kind, hint, run, disabled = false) => ({ key, icon, label, kind, hint, run, disabled, section: current?.key });
  const moves = asked ? movesAt(current?.key, move) : [];

  const status =
    approval.state === "approved" ? lines.done
    : approval.state === "returned" ? lines.returned
    : approval.state === "declined" ? (lines.declined ?? lines.returned)
    : approval.state === "cancelled" ? lines.cancelled
    : approval.can_answer ? lines.asked[current?.key] ?? lines.asked.default
    : lines.waiting[current?.key] ?? lines.waiting.default;

  const steps = approval.steps.map((step, i) => {
    const { given, needed, done } = countOf(step, approval);
    const isCurrent = approval.state === "waiting" && i + 1 === approval.current_step;
    const mine = asked && isCurrent && moves.length > 0;
    return {
      key: step.key,
      title: step.word,
      summary: summary(step, approval, { answerWord, detailOf }),
      state: done ? STATE.DONE : isCurrent ? STATE.CURRENT : STATE.WAITING,
      signatures: { given, needed },
      needsMe: mine,
      body: mine ? (bodyAt?.(step.key) ?? null) : null,
      moves: mine ? (
        <ul className="space-y-3">
          {moves.map((m) => (
            <MoveButton key={m.key} move={m} origin={CHROME.CARD} disabled={busy || m.disabled} busy={busy} onRun={() => m.run()} />
          ))}
        </ul>
      ) : null,
    };
  });

  return <YourMoveCard status={status} steps={steps} />;
}
