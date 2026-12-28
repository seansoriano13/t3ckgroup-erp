import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import toast from "react-hot-toast";
import { cn } from "@/lib/utils";
import { commissionService } from "../../../services/commissionService";
import { approvalService } from "../../../services/approvalService";
import ApprovalYourMove from "../../approval/ApprovalYourMove";
import { refreshAfterAnswer } from "../../approval/afterAnswer";
import { formatPHP } from "../../../constants/sor";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { Tooltip } from "../../ui/Tooltip";
import WarningLine from "../../ui/WarningLine";
import { actorName, cutName, employmentLabel, formatContractDate, formatDay as day, formatPercent, partLabel, roundingNote } from "./commissionView";
import { useNotRegular } from "./useNotRegular";
import { COVERS_CONTRACT, WARRANTY_HELP, beforeAndLeft } from "./warrantyView";

const ASIDE = {
  held_back: { label: "Hold back", done: "Held back", says: "The line leaves this release and joins the next draft. It cannot be brought back to this one." },
  paid_outside: { label: "Paid outside the app", done: "Marked paid outside the app", says: "The SOR never joins any release. This cannot be undone." },
};

/** What happens to a line set aside, when the SOR is paid in two parts (#1912). */
const asideSays = (type, line) =>
  type !== "paid_outside" || !(line.hold || line.part === "warranty")
    ? ASIDE[type].says
    : `${line.part === "warranty" ? "What came back on this line never joins any release. The first part of the SOR, and payments that come later, are not changed." : "This part of the SOR never joins any release. The part kept back for the warranty still joins one."} This cannot be undone.`;

const APPROVAL = "commission_line";

const LINES = {
  done: "Approved. Its figures are fixed.",
  cancelled: "This line is not waiting for approval.",
  asked: { default: "Check the figures, then approve this line." },
  waiting: { default: "Waiting for the Commission Management list." },
};

/** One payment of the part kept back for the warranty (#2028). */
const paymentSays = ({ amount, returnedOn }) => `${formatPHP(amount)} on ${formatContractDate(returnedOn)}`;

const HISTORY = {
  approved: () => "Approved",
  approval_cleared: () => "Approval taken back",
  joined: () => "Joined the draft",
  left: () => "Left the draft",
  adjustment_set: (d) => `${d.name}: ${d.oldPercent == null ? "" : `${formatPercent(d.oldPercent)} changed to `}${formatPercent(d.newPercent)} off`,
  adjustment_removed: (d) => `${d.name}: ${formatPercent(d.oldPercent)} off removed`,
  adjustment_carried: (d) => `${d.name}: ${formatPercent(d.percent)} off carried over from a held line, set by ${d.setByName}`,
  payment_joined: (d) => `Another payment joined: ${paymentSays(d)}`,
  payment_left: (d) => `A payment left: ${paymentSays(d)}`,
  held_back: () => "Held back",
  paid_outside: () => "Marked paid outside the app",
};

/** Asks for the reason (and, for an adjustment, the percent) before one line action. */
function Ask({ ask, line, onClose }) {
  const queryClient = useQueryClient();
  const [percent, setPercent] = useState(ask.person?.adjustment?.percent ?? "");
  const [reason, setReason] = useState("");
  const { type, person } = ask;
  const name = person?.employee.name;
  const number = Number(percent);
  const badPercent = type === "adjust" && (percent === "" || !(number >= 0 && number <= 100));

  const act = useMutation({
    mutationFn: () =>
      type === "takeBack"
        ? approvalService.takeBack({ type: APPROVAL, recordId: line.id, step: "approve", reason: reason.trim() })
        : ASIDE[type]
        ? commissionService.setReleaseLineAside(line.id, type, reason.trim())
        : commissionService.setReleaseAdjustment(line.id, person.employee.id, type === "adjust" ? number : null, reason.trim()),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: APPROVAL, recordId: line.id }),
  });

  const text = type === "takeBack"
    ? { title: `Take approval back: ${line.sorNo}`, says: "The line waits for approval again, with live figures.", confirm: "Take approval back" }
    : ASIDE[type]
    ? { title: `${ASIDE[type].label}: ${line.sorNo}`, says: asideSays(type, line), confirm: ASIDE[type].label }
    : type === "adjust"
      ? { title: `Commission Adjustment: ${name}`, says: "Takes a percentage off this person's amount on this SOR. The company keeps it.", confirm: "Save adjustment" }
      : { title: `Remove adjustment: ${name}`, says: "The person gets their full amount on this SOR again.", confirm: "Remove adjustment" };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={text.title}
      description={text.says}
      confirmLabel={text.confirm}
      confirmDisabled={!reason.trim() || badPercent}
      onConfirm={() => act.mutate()}
    >
      <div className="space-y-3">
        {type === "adjust" && (
          <Input type="number" min="0" max="100" aria-label="Percent taken off" placeholder="Percent taken off" value={percent} onChange={(e) => setPercent(e.target.value)} />
        )}
        <Input aria-label="Reason" placeholder="Why?" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </ConfirmDialog>
  );
}

function Fact({ label, value, help, className }) {
  const figure = <dd tabIndex={help ? 0 : undefined} className={cn("font-mono tabular-nums text-foreground", help && "w-fit rounded-sm underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}>{value}</dd>;
  return (
    <div className={className}>
      <dt className="text-muted-foreground">{label}</dt>
      {help ? <Tooltip content={help}>{figure}</Tooltip> : figure}
    </div>
  );
}

/** What came back, by the day. Several payments on one line are written out over the whole width (#2028). */
function Returned({ hold }) {
  const { returned, returnedOn, payments } = hold;
  if (!payments) return <Fact label="Part returned" value={paymentSays({ amount: returned, returnedOn })} />;
  return <Fact className="col-span-full" label="Part returned" value={`${formatPHP(returned)} in ${payments.length} payments: ${payments.map(paymentSays).join(" · ")}`} />;
}

/** Kept for their status on an Approved release; on a Draft, what happens if it stays as it is (#1902). */
function StatusNote({ person, warning, regularOn }) {
  if (person.parts.length === 0) return null;
  if (person.notRegular) {
    const { keptAmount } = person.notRegular;
    return (
      <div title={`Status that day: ${employmentLabel(person.notRegular)}`}>
        <WarningLine>Kept by the company: not Regular on {formatContractDate(regularOn)} ({formatPHP(keptAmount)})</WarningLine>
      </div>
    );
  }
  if (!warning) return null;
  return <WarningLine>{employmentLabel(warning)}. {warning.removed ? "The company keeps their share." : "Not paid unless they are Regular when the release is approved."}</WarningLine>;
}

/** Someone's whole share when the client keeps a part back, and how this line's amount comes out of it (#1912). */
function Split({ person, part }) {
  const { split } = person;
  if (!split || person.parts.length === 0) return null;
  const others = beforeAndLeft(split);
  return (
    <div title={WARRANTY_HELP} className="text-xs text-muted-foreground">
      <p className="flex justify-between gap-2">
        <span>{part === "warranty" ? "The part kept back, out of the whole share" : "Waits for the warranty, out of the whole share"}</span>
        <span className="font-mono tabular-nums">{formatPHP(split.waits)} of {formatPHP(split.full)}</span>
      </p>
      {/* Of that part, what other releases pay (#2028). */}
      {others && <p className="tabular-nums">{others}</p>}
    </div>
  );
}

/** What was taken off, in the order it applies, each from what the one before left (#1908). StatusNote says the last one, not Regular. */
function Cuts({ person }) {
  const cuts = (person.cuts ?? []).filter((cut) => cut.key !== "not_regular");
  if (cuts.length === 0) return null;
  const { adjustment, amount, parts } = person;
  return (
    <ul aria-label={`Cuts of ${person.employee.name}`} className="space-y-1 text-xs text-amber-11">
      {parts.length > 1 && (
        <li className="flex justify-between gap-2 text-muted-foreground">
          <span>Before cuts</span>
          <span className="font-mono tabular-nums">{formatPHP(amount)}</span>
        </li>
      )}
      {cuts.map((cut, i) => (
        <li key={i} className="flex justify-between gap-2">
          <span className="min-w-0 break-words">
            {cut.key === "adjustment" && adjustment ? `${formatPercent(cut.percent)} off · ${adjustment.by?.name}, ${day(adjustment.at)}: ${cut.reason}` : `${cutName(cut)} off · ${cut.reason}`}
            {cut.detail?.review && ` Reason: ${cut.detail.review.reason}`}
          </span>
          <span className="shrink-0 font-mono tabular-nums">−{formatPHP(cut.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

function Person({ person, part, warning, regularOn, canManage, onAsk }) {
  const { employee, parts, releaseAmount, adjustment } = person;
  return (
    <li aria-label={employee.name} className="space-y-1 py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-foreground">{employee.name}</p>
        <p className="font-mono text-sm font-semibold tabular-nums text-foreground">{formatPHP(releaseAmount)}</p>
      </div>
      {parts.map((share) => (
        <p key={share.role ?? share.positionId ?? share.position} className="flex justify-between gap-2 text-xs text-muted-foreground">
          <span>{partLabel(share)}</span>
          <span className="font-mono tabular-nums">{formatPHP(share.amount)}</span>
        </p>
      ))}
      {parts.length === 0 && <p className="text-xs text-muted-foreground">No share on this SOR any more.</p>}
      <Split person={person} part={part} />
      <Cuts person={person} />
      <StatusNote person={person} warning={warning} regularOn={regularOn} />
      {canManage && (
        <div className="flex flex-wrap justify-end gap-2">
          {adjustment && (
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove adjustment for ${employee.name}`} onClick={() => onAsk({ type: "remove", person })}>
              Remove adjustment
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" aria-label={`Adjust ${employee.name}`} onClick={() => onAsk({ type: "adjust", person })}>
            {adjustment ? "Change" : "Adjust"}
          </Button>
        </div>
      )}
    </li>
  );
}

/** One line of a release: its figures and every person's share, with the Draft's line actions. */
export default function ReleaseLine({ line, canManage, isDraft }) {
  const queryClient = useQueryClient();
  const [ask, setAsk] = useState(null);
  const notRegular = useNotRegular({ enabled: isDraft }).data;
  const approve = useMutation({
    // The fingerprint of the figures on screen: the database refuses if they have moved since.
    mutationFn: () =>
      approvalService.answer({ type: APPROVAL, recordId: line.id, step: "approve", answer: "approved", seenState: "waiting", detail: { fingerprint: line.fingerprint } }),
    onSuccess: () => toast.success("Line approved."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: APPROVAL, recordId: line.id }),
  });
  // An approved line is changed only after its approval is taken back.
  const canChange = canManage && !line.approved;
  const history = line.history.length > 0 && (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {line.history.map((h, i) => (
        <p key={`${h.action}-${h.at}-${i}`}>
          {day(h.at)} · {actorName(h.by)} · {HISTORY[h.action]?.(h.detail) ?? h.action}
          {h.reason && `: ${h.reason}`}
        </p>
      ))}
    </div>
  );

  if (line.status !== "in_release") {
    return (
      <div className="space-y-2">
        <p className="text-sm text-foreground">
          {ASIDE[line.status].done} by {line.actedBy?.name} on {day(line.actedAt)}: {line.reason}
        </p>
        {history}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {line.unrated ? (
        <p className="text-sm text-amber-11">No Commission Rate covers this Contract Date, so there are no figures.</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
            <Fact label="Contract value" value={formatPHP(line.contractValue)} />
            {line.hold && <Fact label="Kept back for the warranty" value={`${formatPHP(line.hold.held)} (${formatPercent(line.hold.percent)})`} help={WARRANTY_HELP} />}
            <Fact label="Commissionable Revenue" value={formatPHP(line.commissionableRevenue)} />
            <Fact label={line.part === "warranty" ? "Pool of the part returned" : line.hold ? "Pool without that part" : "Commission Pool"} value={formatPHP(line.commissionPool)} help={roundingNote(line.rounding, "pool")} />
            <Fact label="Fully collected" value={formatContractDate(line.collectedOn)} />
            {line.hold?.returnedOn && <Returned hold={line.hold} />}
            <Fact label="Kept by company" value={formatPHP(line.keptByCompany)} />
            <Fact label="Not assigned" value={formatPHP(line.unassignedAmount)} />
          </dl>
          {isDraft && line.hold && line.hold.held >= line.hold.contract && <WarningLine>{COVERS_CONTRACT}</WarningLine>}
          {(line.usesOwnDepartments || line.usesOwnHolders) && (
            <p className="text-xs text-muted-foreground">This SOR has its own Department Allocation or Position Holders.</p>
          )}
          <ul className="divide-y divide-border/60">
            {line.people.map((person) => (
              <Person
                key={person.employee.id}
                person={person}
                part={line.part}
                warning={isDraft ? notRegular?.people.find((p) => p.employee.id === person.employee.id) : undefined}
                regularOn={line.regularOn}
                canManage={canChange}
                onAsk={setAsk}
              />
            ))}
          </ul>
        </>
      )}
      {history}
      <ApprovalYourMove
        type={APPROVAL}
        recordId={line.id}
        busy={approve.isPending}
        lines={isDraft ? { ...LINES, done: "Approved. Its shares are fixed. The cuts are fixed when the whole release is approved." } : LINES}
        answerWord={{ approved: "Approved" }}
        movesAt={(_step, move) => [
          move("approve", Check, "Approve line", "approve", "Keeps a fixed copy of these shares and rates.", () => approve.mutate(), line.unrated),
        ]}
      />
      {canChange && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-border/60 pt-3">
          {Object.entries(ASIDE).map(([type, { label }]) => (
            <Button key={type} type="button" variant="outline" size="sm" onClick={() => setAsk({ type })}>
              {label}
            </Button>
          ))}
        </div>
      )}
      {canManage && line.approved && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-3">
          <p className="text-xs text-muted-foreground">Take the approval back to change this line.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setAsk({ type: "takeBack" })}>
            Take approval back
          </Button>
        </div>
      )}
      {ask && <Ask ask={ask} line={line} onClose={() => setAsk(null)} />}
    </div>
  );
}
