import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { approvalService } from "../../../services/approvalService";
import ApprovalYourMove from "../../approval/ApprovalYourMove";
import { refreshAfterAnswer } from "../../approval/afterAnswer";
import { formatPHP } from "../../../constants/sor";
import { manilaDayOf } from "@/lib/manilaDate.js";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { formatContractDate, formatPercent, shareRoleLabel } from "./commissionView";

const day = (at) => formatContractDate(manilaDayOf(at));

const partLabel = (part) =>
  part.role
    ? `${shareRoleLabel(part.role)} ${formatPercent(part.percent)}`
    : `${part.department}: ${part.position} ${formatPercent(part.percent)}`;

const ASIDE = {
  held_back: { label: "Hold back", done: "Held back", says: "The line leaves this release and joins the next draft. It cannot be brought back to this one." },
  paid_outside: { label: "Paid outside the app", done: "Marked paid outside the app", says: "The SOR never joins any release. This cannot be undone." },
};

const APPROVAL = "commission_line";

const LINES = {
  done: "Approved. Its figures are fixed.",
  cancelled: "This line is not waiting for approval.",
  asked: { default: "Check the figures, then approve this line." },
  waiting: { default: "Waiting for the Commission Management list." },
};

const HISTORY = {
  approved: () => "Approved",
  approval_cleared: () => "Approval taken back",
  joined: () => "Joined the draft",
  left: () => "Left the draft",
  adjustment_set: (d) => `${d.name}: ${d.oldPercent == null ? "" : `${formatPercent(d.oldPercent)} changed to `}${formatPercent(d.newPercent)} off`,
  adjustment_removed: (d) => `${d.name}: ${formatPercent(d.oldPercent)} off removed`,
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
    ? { title: `${ASIDE[type].label}: ${line.sorNo}`, says: ASIDE[type].says, confirm: ASIDE[type].label }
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

function Fact({ label, value }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function Person({ person, canManage, onAsk }) {
  const { employee, parts, amount, releaseAmount, adjustment } = person;
  return (
    <li aria-label={employee.name} className="space-y-1 py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-foreground">{employee.name}</p>
        <p className="font-mono text-sm font-semibold tabular-nums text-foreground">{formatPHP(releaseAmount)}</p>
      </div>
      {parts.map((part) => (
        <p key={part.role ?? part.positionId ?? part.position} className="flex justify-between gap-2 text-xs text-muted-foreground">
          <span>{partLabel(part)}</span>
          <span className="font-mono tabular-nums">{formatPHP(part.amount)}</span>
        </p>
      ))}
      {parts.length === 0 && <p className="text-xs text-muted-foreground">No share on this SOR any more.</p>}
      {adjustment && (
        <p className="text-xs text-amber-11">
          {formatPercent(adjustment.percent)} off · {adjustment.by?.name}, {day(adjustment.at)}: {adjustment.reason} (was {formatPHP(amount)})
        </p>
      )}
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
export default function ReleaseLine({ line, canManage }) {
  const queryClient = useQueryClient();
  const [ask, setAsk] = useState(null);
  const approve = useMutation({
    mutationFn: () => approvalService.answer({ type: APPROVAL, recordId: line.id, step: "approve", answer: "approved", seenState: "waiting" }),
    onSuccess: () => toast.success("Line approved."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: APPROVAL, recordId: line.id }),
  });
  // An approved line is changed only after its approval is taken back.
  const canChange = canManage && !line.approved;
  const history = line.history.length > 0 && (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {line.history.map((h) => (
        <p key={`${h.action}-${h.at}`}>
          {day(h.at)} · {h.by?.name ?? "System"} · {HISTORY[h.action]?.(h.detail) ?? h.action}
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
            <Fact label="Commissionable Revenue" value={formatPHP(line.commissionableRevenue)} />
            <Fact label="Commission Pool" value={formatPHP(line.commissionPool)} />
            <Fact label="Fully collected" value={formatContractDate(line.collectedOn)} />
            <Fact label="Kept by company" value={formatPHP(line.keptByCompany)} />
            <Fact label="Not assigned" value={formatPHP(line.unassignedAmount)} />
          </dl>
          {(line.usesOwnDepartments || line.usesOwnHolders) && (
            <p className="text-xs text-muted-foreground">This SOR has its own Department Allocation or Position Holders.</p>
          )}
          <ul className="divide-y divide-border/60">
            {line.people.map((person) => (
              <Person key={person.employee.id} person={person} canManage={canChange} onAsk={setAsk} />
            ))}
          </ul>
        </>
      )}
      {history}
      <ApprovalYourMove
        type={APPROVAL}
        recordId={line.id}
        busy={approve.isPending}
        lines={LINES}
        answerWord={{ approved: "Approved" }}
        movesAt={(_step, move) => [
          move("approve", Check, "Approve line", "approve", "Keeps a fixed copy of these figures.", () => approve.mutate(), line.unrated),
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
