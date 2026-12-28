import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Undo2, X } from "lucide-react";
import toast from "react-hot-toast";
import { cn } from "@/lib/utils";
import { useAuth } from "../../../../context/AuthContext";
import { useFileAttachments } from "../../../../hooks/useFileAttachments";
import { approvalService } from "../../../../services/approvalService";
import { negligenceService } from "../../../../services/negligenceService";
import ApprovalYourMove from "../../../approval/ApprovalYourMove";
import { refreshAfterAnswer } from "../../../approval/afterAnswer";
import DetailGrid from "../../../record/DetailGrid";
import StatusBadge from "../../../StatusBadge";
import { AttachmentField, AttachmentList } from "../../../ui/Attachments";
import { Button } from "../../../ui/button";
import ConfirmDialog from "../../../ui/ConfirmDialog";
import { FieldBox } from "../../../ui/FieldBox";
import PageLoading from "../../../ui/PageLoading";
import QueryError from "../../../ui/QueryError";
import RecordNotFound from "../../../ui/RecordNotFound";
import { SelectField } from "../../../ui/SelectField";
import { Textarea } from "../../../ui/textarea";
import { actorName, formatContractDate, formatDay } from "../commissionView";
import { refreshCommission } from "../refreshCommission";
import { HISTORY, LEVELS, caseAbout, caseBadge, levelLabel, nextLine, outcomeLines } from "./negligenceView";

const APPROVAL = "negligence_case";
const DONE = { approved: "Decided.", declined: "Dismissed.", returned: "Sent back." };

function Block({ title, children, className }) {
  return (
    <section aria-label={title} className={cn("space-y-2 border-t border-border/60 pt-4", className)}>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}
const Words = ({ children }) => <p className="text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground">{children}</p>;
const Quiet = ({ children }) => <p className="text-xs text-muted-foreground">{children}</p>;

/** The one answer the person named gives, with files if they want. */
function MyAnswer({ data }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const files = useFileAttachments({ uploadFile: negligenceService.uploader(user?.id) });
  const send = useMutation({
    mutationFn: async () => negligenceService.answer(data.id, text.trim(), await files.upload()),
    onSuccess: () => toast.success("Your answer was sent."),
    onError: (err) => err.name !== "AbortError" && toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "negligence"),
  });
  return (
    <Block title="Your side">
      <Textarea aria-label="Your side" rows={5} value={text} onChange={(e) => setText(e.target.value)} disabled={send.isPending} placeholder="Say what happened as you saw it." />
      <AttachmentField label="Files" attachments={files} disabled={send.isPending} hint="If they help: photos, messages or documents. Only the people on this case can open them." />
      <div className="flex justify-end">
        <Button type="button" disabled={!text.trim() || send.isPending} onClick={() => setAsking(true)}>
          {send.isPending ? "Sending…" : "Send my answer"}
        </Button>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        layer="dialog-over"
        title="Send your answer?"
        description="You can answer once, so check it first. The people who decide read it, and it cannot be changed after."
        confirmLabel="Send my answer"
        onConfirm={() => send.mutate()}
      />
    </Block>
  );
}

function Answers({ data, viewerId }) {
  // Their own is a form while they can still answer.
  const people = data.people.filter((p) => !(data.canAnswer && p.employee.id === viewerId));
  if (people.length === 0) return null;
  const waiting = data.status === "answering";
  return (
    <Block title={data.wholeDepartment ? "Their answers" : "The answer"}>
      <ul className="space-y-3">
        {people.map((p) => (
          <li key={p.employee.id} className="space-y-1.5">
            <Quiet>
              <span className="font-medium text-foreground">{p.employee.name}</span>
              {p.answeredAt ? ` answered on ${formatDay(p.answeredAt)}` : waiting ? " has not answered yet" : " did not answer"}
            </Quiet>
            {p.answer && <Words>{p.answer}</Words>}
            <AttachmentList attachments={p.files} />
          </li>
        ))}
      </ul>
    </Block>
  );
}

function Decision({ decision, final }) {
  const { level, reason, by, at, second } = decision;
  return (
    <Block title={final ? "The decision" : "The first decision, not final yet"}>
      <p className="text-sm font-medium text-foreground">{level ? levelLabel(level) : "Dismissed"}</p>
      <Words>{reason}</Words>
      <Quiet>
        {by?.name} on {formatDay(at)}
        {second && `, agreed by ${second.by?.name} on ${formatDay(second.at)}`}
        {second?.reason && `: ${second.reason}`}
      </Quiet>
    </Block>
  );
}

/** What a decided case did to the commission (#1910). The database leaves out the amounts this viewer may not see. */
function Outcome({ data, viewerId }) {
  const { text, lines, warranty } = outcomeLines(data, viewerId);
  return (
    <Block title="What it does to the commission">
      <OutcomeWords text={text} lines={lines} />
      {warranty?.map((part, i) => <OutcomeWords key={i} text={`The part kept back for the warranty: ${part.text}`} lines={part.lines} />)}
    </Block>
  );
}

function OutcomeWords({ text, lines }) {
  return (
    <>
      <p className="text-sm text-foreground">{text}</p>
      {lines.length > 0 && (
        <ul className="space-y-1 text-sm tabular-nums text-amber-11">
          {lines.map((line) => <li key={line} className="break-words">{line}</li>)}
        </ul>
      )}
    </>
  );
}

/** The Final Approvers' moves, on the engine's Your move card. */
function Deciding({ data }) {
  const queryClient = useQueryClient();
  const [level, setLevel] = useState(data.levelFiled);
  const [reason, setReason] = useState("");
  const why = reason.trim();
  const act = useMutation({
    mutationFn: ({ step, answer }) =>
      approvalService.answer({ type: APPROVAL, recordId: data.id, step, answer, reason: why || null, detail: step === "decide" && answer === "approved" ? { level } : {}, seenState: "waiting" }),
    onSuccess: (_result, { answer }) => {
      setReason("");
      toast.success(DONE[answer]);
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: APPROVAL, recordId: data.id }),
  });
  const both = (needed) => (needed ? " The other Final Approver has to agree." : "");
  const proposed = data.decision && (data.decision.level ? levelLabel(data.decision.level) : "dismissing the case");

  return (
    <ApprovalYourMove
      type={APPROVAL}
      recordId={data.id}
      busy={act.isPending}
      lines={{
        done: nextLine(data).text,
        declined: nextLine(data).text,
        cancelled: "Withdrawn.",
        asked: { decide: "Read both sides, then decide.", second: `${data.decision?.by?.name ?? "The first Final Approver"} decided: ${proposed}. Do you agree?` },
        waiting: { default: nextLine(data).text },
      }}
      answerWord={{ approved: "Decided", declined: "Dismissed", returned: "Sent back" }}
      detailOf={(answer) => (answer.detail?.level ? ` as ${levelLabel(answer.detail.level)}` : "")}
      bodyAt={(step) => (
        <div className="space-y-3">
          {step === "decide" && (
            <SelectField label="Level" className="w-full" value={level} onChange={setLevel} options={LEVELS.map((l) => ({ ...l, label: l.value === data.levelFiled ? `${l.label} (as filed)` : l.label }))} />
          )}
          <FieldBox label={step === "decide" ? "Reason" : "Reason (needed to send it back)"} required={step === "decide"} bare>
            <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Say why. The person it is about reads this." />
          </FieldBox>
        </div>
      )}
      movesAt={(step, move) =>
        step === "decide"
          ? [
              move("decide", Check, `Decide: ${levelLabel(level)}`, "approve", `${level === data.levelFiled ? "Agrees with the level as filed." : `Changes the level from ${levelLabel(data.levelFiled)}.`}${both(level === "critical" ? data.needsBoth.critical : data.needsBoth.other)}`, () => act.mutate({ step, answer: "approved" }), !why),
              move("dismiss", X, "Dismiss the case", "neutral", `It stays on record as dismissed and changes nothing.${both(data.needsBoth.other)}`, () => act.mutate({ step, answer: "declined" }), !why),
            ]
          : [
              move("agree", Check, "I agree", "approve", "The decision is final. This cannot be undone.", () => act.mutate({ step, answer: "approved" })),
              move("back", Undo2, "Send it back", "return", "The first Final Approver decides again, with your reason.", () => act.mutate({ step, answer: "returned" }), !why),
            ]
      }
    />
  );
}

/** For whoever filed it, until it is decided. */
function Withdraw({ data }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const withdraw = useMutation({
    mutationFn: () => negligenceService.withdraw(data.id, reason.trim()),
    onSuccess: () => toast.success("Case withdrawn."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: APPROVAL, recordId: data.id }),
  });
  return (
    <div className="flex justify-end">
      <Button type="button" variant="outline" size="sm" disabled={withdraw.isPending} onClick={() => setAsking(true)}>
        Withdraw this case
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        layer="dialog-over"
        title="Withdraw this case?"
        description="For a case filed by mistake. It stays on record as withdrawn and changes nothing."
        confirmLabel="Withdraw case"
        confirmDisabled={!reason.trim()}
        onConfirm={() => withdraw.mutate()}
      >
        <Textarea aria-label="Reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why? The person it is about reads this." />
      </ConfirmDialog>
    </div>
  );
}

/**
 * One Negligence Case (#1909): the claim and its proof, the answer, the decision and the history, with the
 * viewer's own move. The same on its page (where notices lead) and over an SOR's Commission view.
 */
export default function NegligenceCase({ caseId }) {
  const { user } = useAuth();
  const { data, error, refetch } = useQuery({
    queryKey: ["negligenceCase", caseId],
    queryFn: () => negligenceService.getCase(caseId),
    enabled: !!caseId,
    // Another person's move, or a new day, changes it.
    refetchOnMount: "always",
    retry: false,
  });
  if (error) return error.code === "P0002" || error.code === "22P02" ? <RecordNotFound recordType="case" /> : <QueryError title="Couldn't load this case" onRetry={refetch} />;
  if (!data) return <PageLoading label="the case" />;

  const next = nextLine(data);
  const about = caseAbout(data, (p) => (p.employee.id === user?.id ? "you" : p.employee.name));
  const sentBack = data.status === "deciding" && data.history.findLast((h) => h.action === "sent_back");

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <h2 className="text-lg font-semibold text-foreground">Case about {about}</h2>
          <StatusBadge {...caseBadge(data.status, data.decision?.level)} />
        </div>
        <p className="text-sm text-muted-foreground">{[data.sorCode, data.projectTitle].filter(Boolean).join(" · ")}</p>
        <p role="status" className={cn("text-sm font-medium", next.missing ? "text-amber-11" : "text-foreground")}>{next.text}</p>
      </div>

      <DetailGrid
        min="9rem"
        items={[
          { label: "Department", value: data.department },
          { label: "Level as filed", value: levelLabel(data.levelFiled) },
          { label: "Day it happened", value: formatContractDate(data.happenedOn) },
          { label: "Filed by", value: `${data.filedBy?.name ?? "Former employee"}, ${formatContractDate(data.filedOn)}` },
          { label: "Last day to answer", value: formatContractDate(data.answerUntil) },
        ]}
      />
      <Block title="What was reported">
        <Words>{data.description}</Words>
        <AttachmentList attachments={data.proof} />
      </Block>

      {data.canAnswer && <MyAnswer data={data} />}
      <Answers data={data} viewerId={user?.id} />
      {sentBack && (
        <Block title="Sent back">
          <Words>{sentBack.reason}</Words>
          <Quiet>{sentBack.by?.name} did not agree with the first decision, on {formatDay(sentBack.at)}</Quiet>
        </Block>
      )}
      {data.decision && <Decision decision={data.decision} final={data.status !== "confirming"} />}
      {data.outcome && <Outcome data={data} viewerId={user?.id} />}
      {data.status === "withdrawn" && (
        <Block title="Why it was withdrawn">
          <Words>{data.history.at(-1).reason}</Words>
        </Block>
      )}
      {data.canDecide && <Deciding key={data.status} data={data} />}

      <Block title="History">
        <ol className="space-y-1 text-xs text-muted-foreground">
          {data.history.map((h) => (
            <li key={`${h.action}-${h.at}`}>
              {formatDay(h.at)} · {actorName(h.by)} {HISTORY[h.action](h.detail)}
              {h.reason && `: ${h.reason}`}
            </li>
          ))}
        </ol>
      </Block>
      {data.canWithdraw && <Withdraw data={data} />}
    </div>
  );
}
