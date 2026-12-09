import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DetailRow, DetailSection, NotePresets, PersonChip } from "@/components/ui/DetailParts";
import { SlideOverBody, SlideOverFooter } from "@/components/ui/SlideOver";
import { APPROVE_CLASS } from "@/components/ui/approveClass";
import { approvalRecordKey } from "../../../components/approval/approvalKeys";
import { approvalService } from "../../../services/approvalService";
import { formatDate } from "../../../utils/formatDate.js";
import { relativeAge } from "../../../utils/approvalItems.js";
import { APPROVAL_TYPES } from "./approvalTypes";

const ANSWER_WORD = { approved: "Approved", declined: "Declined", returned: "Returned" };

/** One step in the panel: its word, and who answered it and why, or that it is waiting. */
function stepLine(step, index, approval) {
  const answer = (approval.answers || []).filter((a) => a.step === step.key && !a.cleared_at).at(-1);
  if (answer) {
    const when = answer.at ? ` · ${formatDate(answer.at)}` : "";
    const why = answer.reason ? ` · ${answer.reason}` : "";
    return `${ANSWER_WORD[answer.answer] ?? answer.answer} by ${answer.by_name || "an approver"}${when}${why}`;
  }
  return index + 1 === approval.current_step && approval.state === "waiting" ? "Waiting" : "Not reached yet";
}

/**
 * The one review panel for every engine Approval type (#1513): who asked, how long it has waited, the
 * steps, why you are seeing this, the reason box and the answers in the module's own words, with a slot
 * for what is particular to the type. A type whose yes carries more (a task's grade, #1521) gives an
 * `AnswerDetail` field and `detailReady`; the yes waits until it is ready.
 * `onAnswer({ item, step, answer, reason, detail })` records it.
 */
export function EngineReview({ item, onAnswer, isSubmitting }) {
  const def = APPROVAL_TYPES[item.typeKey];
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState({});
  const approval = useQuery({
    queryKey: approvalRecordKey(item.typeKey, item.id),
    queryFn: () => approvalService.forRecord(item.typeKey, item.id),
  });
  const data = approval.data;
  const step = data?.steps?.[(data?.current_step ?? 1) - 1];
  // A step the type answers in the record's own window (a Group Task's rating) has no buttons here.
  const answers = def?.answerElsewhere?.includes(step?.key)
    ? []
    : (step?.answers ?? []).filter((a) => a === "approved" || a === "declined" || a === "returned");
  const needsReason = reason.trim() === "";
  // A step that only allows a yes has nothing to explain: no reason box.
  const asksReason = answers.some((a) => a !== "approved");
  const Slot = def?.Slot;
  const AnswerDetail = def?.AnswerDetail;
  const detailReady = !def?.detailReady || def.detailReady(step?.key, detail);

  const word = (answer) => def?.stepLabels?.[step?.key]?.[answer] ?? def?.labels?.[answer] ?? (answer === "approved" ? step?.word : answer === "declined" ? "Decline" : "Return");

  return (
    <>
      <SlideOverBody>
        <PersonChip person={item.person} size="lg" detail="Asked" />

        <DetailSection title={item.typeLabel}>
          <dl className="divide-y divide-border/70">
            <DetailRow label="Number">{item.ref}</DetailRow>
            <DetailRow label="Waiting">
              <span className={item.isStale ? "font-semibold text-amber-11" : ""}>{relativeAge(item.clockAt).replace(" ago", "")}</span>
            </DetailRow>
          </dl>
        </DetailSection>

        {Slot && <Slot item={item} />}

        {data?.steps?.length > 0 && (
          <DetailSection title="Steps">
            <ol className="divide-y divide-border/70" aria-label="Steps">
              {data.steps.map((s, i) => (
                <li key={s.key} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
                  <span className="font-medium text-foreground">{s.word}</span>
                  <span className="text-right text-muted-foreground">{stepLine(s, i, data)}</span>
                </li>
              ))}
            </ol>
          </DetailSection>
        )}

        <p className="rounded-xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <span className="font-semibold text-foreground">Why you’re seeing this. </span>
          {def?.why(item) ?? `You are asked at the ${item.stepWord ?? "current"} step.`}
        </p>
      </SlideOverBody>

      {data?.can_answer && answers.length > 0 && (
        <SlideOverFooter>
          {AnswerDetail && <AnswerDetail stepKey={step.key} value={detail} onChange={setDetail} />}
          {asksReason && <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            aria-label={def?.reasonLabel ?? "Reason"}
            placeholder={def?.reasonPlaceholder ?? "Reason (needed to decline or return)."}
            className="min-h-0 resize-none bg-card text-[13px] md:text-[13px]"
          />}
          {asksReason && def?.reasonPresets && <NotePresets presets={def.reasonPresets} onPick={(q) => setReason((n) => (n ? `${n} ${q}` : q))} />}
          <div className="flex gap-2">
            {[...answers].reverse().map((answer) =>
              answer === "approved" ? (
                <Button
                  key={answer}
                  className={`flex-1 ${APPROVE_CLASS}`}
                  disabled={isSubmitting || !detailReady}
                  onClick={() => onAnswer({ item, step: step.key, answer, reason: reason.trim() || null, detail })}
                >
                  {word(answer)}
                </Button>
              ) : (
                <Button
                  key={answer}
                  variant="destructive"
                  className="flex-1"
                  disabled={isSubmitting || needsReason}
                  onClick={() => onAnswer({ item, step: step.key, answer, reason: reason.trim() })}
                >
                  {word(answer)}
                </Button>
              ),
            )}
          </div>
        </SlideOverFooter>
      )}
    </>
  );
}
