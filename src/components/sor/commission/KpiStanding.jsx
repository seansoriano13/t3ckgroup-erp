import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { manilaDayOf } from "@/lib/manilaDate.js";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";
import { formatContractDate } from "./commissionView";
import { deciderName, describeStep, isWholeScore } from "./kpiView";
import { refreshCommission } from "./refreshCommission";

/** Sends one step on a score, then reads the scores again: also after a refusal, which means they moved. */
function useStep(send, message, onDone) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => {
      toast.success(message);
      onDone?.();
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "kpiScore"),
  });
}

/** The person's one question about their own score. */
function AskForm({ data, onDone }) {
  const [note, setNote] = useState("");
  const { open, decider } = data.standing;
  const ask = useStep(() => kpiScoreService.question(data.cycleStart, note.trim()), "Question sent.", onDone);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (note.trim()) ask.mutate();
      }}
    >
      <Textarea label="Your question" placeholder="What looks wrong?" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {open === "to_type" ? `You have no score yet. ${deciderName(decider)} reads this before typing it, and you can't ask again after.` : "You can send one question for this cycle."}
        </p>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
          <Button type="submit" size="sm" disabled={!note.trim() || ask.isPending}>Send question</Button>
        </div>
      </div>
    </form>
  );
}

/** Types, changes or answers, for the Final Approver who decides this person's score. The facts are right above it. */
function DecideForm({ data, onDone }) {
  const { open, question, questionsUntil, fixed } = data.standing;
  const [score, setScore] = useState(data.score == null ? "" : String(data.score));
  const [reason, setReason] = useState("");
  const answering = !!question && !data.standing.answer;
  const same = data.score != null && score !== "" && Number(score) === data.score;
  const keeps = answering && same;
  const ready = isWholeScore(score) && reason.trim() && (keeps || !same);
  const save = useStep(
    () =>
      keeps
        ? kpiScoreService.answer(data.employee.id, data.cycleStart, reason.trim())
        : kpiScoreService.setScore(data.employee.id, data.cycleStart, Number(score), reason.trim()),
    keeps ? "Answer sent." : "Score saved.",
    onDone,
  );
  const action = keeps ? `Answer and keep ${data.score}` : answering && data.score != null ? "Answer and change score" : data.score == null ? "Save score" : "Change score";
  return (
    <form
      aria-label="Decide the score"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
        <Input label="Score, 0 to 100" type="number" inputMode="numeric" min={0} max={100} step={1} value={score} onChange={(e) => setScore(e.target.value)} />
        <Textarea label={answering ? "Your answer" : "Reason"} placeholder="They will read this" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {open === "to_type" && !question && !fixed ? `They can question it until ${formatContractDate(questionsUntil)}, so type it early.` : "They see the old score, the new one and what you write."}
        </p>
        <div className="ml-auto flex gap-2">
          {onDone && <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>}
          <Button type="submit" size="sm" disabled={!ready || save.isPending}>{action}</Button>
        </div>
      </div>
    </form>
  );
}

const Said = ({ who, at, children }) => (
  <div className="text-sm">
    <p className="text-xs text-muted-foreground">{who}, {formatContractDate(manilaDayOf(at))}</p>
    <p className="whitespace-pre-line break-words text-foreground">{children}</p>
  </div>
);

/** What still has to happen, or that nothing moves the score any more. */
function statusLine({ isMine, score, standing }) {
  const { source, open, fixed, decider, canDecide, questionsUntil } = standing;
  const who = deciderName(decider);
  if (canDecide && open === "to_type") return "This score is yours to type.";
  if (canDecide && open === "question") return "This question is yours to answer.";
  if (open === "to_type") return isMine ? `${who} will type your score.` : `Waiting for ${who} to type it.`;
  if (open === "question") return isMine ? `Your question is waiting for ${who}.` : `A question is waiting for ${who}.`;
  if (fixed) return "This score is fixed. Later grades and tasks don't move it.";
  if (score == null) return null;
  return `This score is fixed after ${formatContractDate(questionsUntil)}.${source === "computed" ? " Until then, a late grade still counts." : ""}`;
}

/**
 * How one person's score of an ended cycle becomes final (#1907): what is still open, their question and its
 * answer, the box to decide it (for the one Final Approver who may) and every step so far. The database decides
 * who gets which part; a head is not sent what was written.
 */
export default function KpiStanding({ data }) {
  const [form, setForm] = useState(null);
  const { standing, isMine } = data;
  if (!standing?.isOver) return null;
  const { canDecide, canQuestion, open, question, answer, history } = standing;
  const close = () => setForm(null);
  // Something waits for this viewer, so the box is open already.
  const mustDecide = canDecide && (open === "to_type" || open === "question");
  const status = statusLine(data);
  // The question and its answer are written out above the history, so it doesn't repeat them.
  const written = [question?.note, answer?.note];
  if (!status && !canDecide && !canQuestion && !history?.length) return null;

  return (
    <section aria-label="Deciding this score" className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {status && <p className="text-sm text-foreground">{status}</p>}
        {!form && !mustDecide && (
          <div className="flex gap-2">
            {canQuestion && (
              <Button type="button" variant="outline" size="sm" onClick={() => setForm("ask")}>
                Ask about this score
              </Button>
            )}
            {canDecide && data.score != null && (
              <Button type="button" variant="outline" size="sm" onClick={() => setForm("decide")}>
                Change score
              </Button>
            )}
          </div>
        )}
      </div>
      {canQuestion && !form && (
        <p className="text-xs text-muted-foreground">If something looks wrong, you can send one question until {formatContractDate(standing.questionsUntil)}.</p>
      )}
      {question && <Said who={isMine ? "You asked" : "They asked"} at={question.at}>{question.note}</Said>}
      {answer && <Said who={`${answer.by?.name ?? "A Commission Final Approver"} answered`} at={answer.at}>{answer.note}</Said>}
      {form === "ask" && canQuestion && <AskForm data={data} onDone={close} />}
      {canDecide && (mustDecide || form === "decide") && <DecideForm data={data} onDone={mustDecide ? undefined : close} />}
      {history?.length > 0 && (
        <div className="space-y-0.5 border-t border-border pt-3 text-xs text-muted-foreground">
          <p className="font-semibold text-foreground">History</p>
          {history.map((step) => (
            <p key={`${step.action}-${step.at}`} className="break-words">
              {formatContractDate(manilaDayOf(step.at))} · {step.by?.name ?? "The app"} · {describeStep(written.includes(step.note) ? { ...step, note: null } : step)}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
