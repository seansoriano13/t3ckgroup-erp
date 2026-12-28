import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { formatPHP } from "../../../constants/sor";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";
import { Tooltip } from "../../ui/Tooltip";
import WarningLine from "../../ui/WarningLine";
import { formatContractDate, formatDay, formatPercent, waitingReasons } from "./commissionView";
import { refreshCommission } from "./refreshCommission";
import { ReleaseName } from "./ReleaseFacts";
import ReasonForm from "./ReasonForm";
import UndoForm from "./UndoForm";
import { useFocusBack } from "./useFocusBack";
import { COVERS_CONTRACT, REST_IS_GONE, WARRANTY_HELP, warrantyBadge } from "./warrantyView";

/** One payment of the part kept back: its day and its amount. All that still waits is filled in. */
function RecordPayment({ opportunityId, waits, busy, save, onClose }) {
  const [returnedOn, setReturnedOn] = useState("");
  const [amount, setAmount] = useState(String(waits));
  const ids = useId();
  const number = Number(amount);
  // What is wrong with what was typed. Nothing typed yet is not a mistake.
  const problem = amount === "" ? "" : !(Math.round(number * 100) > 0) ? "The amount must be more than zero." : number > waits ? `Only ${formatPHP(waits)} still waits, so a payment cannot be more than that.` : "";

  return (
    <div className="space-y-3 rounded-lg border border-border/60 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldBox bare required label="Date returned" htmlFor={`${ids}-date`}>
          <Input id={`${ids}-date`} autoFocus type="date" required value={returnedOn} onChange={(e) => setReturnedOn(e.target.value)} />
        </FieldBox>
        <FieldBox bare required label="Amount returned" htmlFor={`${ids}-amount`}>
          <Input id={`${ids}-amount`} type="number" inputMode="decimal" min={0} step={0.01} required error={!!problem} aria-invalid={!!problem} aria-describedby={problem ? `${ids}-problem` : undefined} value={amount} onChange={(e) => setAmount(e.target.value)} />
          {problem && <p id={`${ids}-problem`} className="pl-1 text-xs text-destructive">{problem}</p>}
        </FieldBox>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button type="button" variant="outline" size="sm" disabled={busy || !returnedOn || amount === "" || !!problem}
          onClick={() => save(() => commissionService.recordWarrantyReturn(opportunityId, { returnedOn, amount: number }))}>
          Save payment
        </Button>
      </div>
    </div>
  );
}

/** Pesos where they came, and always the part of the contract. */
const amountOf = (percent, pesos) => (pesos != null ? `${formatPHP(pesos)} (${formatPercent(percent)} of the contract)` : `${formatPercent(percent)} of the contract`);

/** One record of what the client did, with its Undo for whoever may. `undoes` names it in "Undo ...". */
function HoldRecord({ label, undoes, note, who, undoing, onUndoing, canUndo, busy, onUndo, children }) {
  const undoButton = useFocusBack(undoing);
  return (
    <li aria-label={label} className="space-y-1.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-xs text-muted-foreground">
          {children}
          <p>{who.by?.name} · {formatDay(who.at)}</p>
        </div>
        {canUndo && !undoing && (
          <Button ref={undoButton} type="button" variant="ghost" size="sm" aria-label={`Undo ${undoes}`} onClick={() => onUndoing(true)}>Undo</Button>
        )}
      </div>
      {undoing && canUndo && <UndoForm label={undoes} note={note} action="Undo" busy={busy} onClose={() => onUndoing(false)} onUndo={onUndo} />}
    </li>
  );
}

/** Every payment, and every "the rest will not come back", that was undone, with what it said. Pesos came for the full view only. */
export function WarrantyHistory({ history }) {
  return history.map((h) => {
    const pesos = h.returned ?? h.rest;
    const part = h.percent == null ? "" : `, ${formatPercent(h.percent)} of the contract${pesos != null ? ` (${formatPHP(pesos)})` : ""}`;
    return (
      <p key={h.id} className="text-xs break-words text-muted-foreground">
        Recorded by {h.by?.name} on {formatDay(h.at)}: {h.closed ? "the rest will not come back" : `returned ${formatContractDate(h.returnedOn)}`}{part}
        {h.note && ` (${h.note})`}
        , undone by {h.undoneBy?.name} on {formatDay(h.undoneAt)}{h.reason && `: ${h.reason}`}
      </p>
    );
  });
}

/**
 * The part of the contract the client keeps back until the warranty ends (#1912), among the Release Conditions: each
 * payment that came back with its release, and what still waits (#2028). `hold` has pesos for the full view only.
 */
export default function WarrantyHold({ opportunityId, hold }) {
  const queryClient = useQueryClient();
  // What is open: "record", "close", "undo-close", or the id of the payment being undone.
  const [open, setOpen] = useState(null);
  const change = useMutation({
    mutationFn: (run) => run(),
    onSuccess: () => setOpen(null),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "conditions"),
  });
  const recordButton = useFocusBack(open === "record");
  const closeButton = useFocusBack(open === "close");
  const { payments, closed } = hold;
  const undo = (condition, paymentId) => (reason) => change.mutate(() => commissionService.undoReleaseCondition(opportunityId, condition, reason, paymentId));

  return (
    <li aria-label="Warranty Hold" className="space-y-1.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <Tooltip content={WARRANTY_HELP}>
            <p tabIndex={0} className="w-fit rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              Warranty Hold <span className="text-xs font-normal text-muted-foreground">· {formatPercent(hold.percent)} of the contract{hold.held != null && `, ${formatPHP(hold.held)}`}</span>
            </p>
          </Tooltip>
          {hold.state === "partly_returned" && (
            <p className="text-xs text-muted-foreground">
              Came back: {amountOf(hold.returnedPercent, hold.returned)}. Still waits: {amountOf(hold.waitsPercent, hold.waits)}.
            </p>
          )}
          {hold.coversContract && <WarningLine>{COVERS_CONTRACT}</WarningLine>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <StatusBadge {...warrantyBadge(hold)} />
          {hold.canRecord && !["record", "close"].includes(open) && (
            <>
              <Button ref={recordButton} type="button" variant="outline" size="sm" onClick={() => setOpen("record")}>Record payment</Button>
              <Button ref={closeButton} type="button" variant="ghost" size="sm" title="For when the client will not return what still waits. It can be undone." onClick={() => setOpen("close")}>{REST_IS_GONE}</Button>
            </>
          )}
        </div>
      </div>

      {open === "record" && hold.canRecord && <RecordPayment opportunityId={opportunityId} waits={hold.waits} busy={change.isPending} save={change.mutate} onClose={() => setOpen(null)} />}
      {open === "close" && hold.canRecord && (
        <ReasonForm label={REST_IS_GONE} placeholder="Why will the client keep it?" action="Save" busy={change.isPending} onClose={() => setOpen(null)} onSave={(reason) => change.mutate(() => commissionService.closeWarrantyHold(opportunityId, reason))} />
      )}

      {(payments.length > 0 || closed) && (
        <ul aria-label="What the client returned" className="space-y-2">
          {payments.map((p) => (
            <HoldRecord key={p.id} label={`Payment of ${formatContractDate(p.returnedOn)}`} undoes={`the payment of ${formatContractDate(p.returnedOn)}, ${p.amount != null ? formatPHP(p.amount) : `${formatPercent(p.percent)} of the contract`}`}
              note={closed && "This also undoes that the rest will not come back, with the same reason."} who={p} canUndo={p.canUndo} busy={change.isPending}
              undoing={open === p.id} onUndoing={(on) => setOpen(on ? p.id : null)} onUndo={undo("warranty_return", p.id)}>
              <p className="text-foreground tabular-nums">Returned {formatContractDate(p.returnedOn)}: {amountOf(p.percent, p.amount)}</p>
              {p.note && <p className="break-words">{p.note}</p>}
              {p.schedule && (
                <>
                  <span className="inline-flex flex-wrap items-center gap-1.5">Release: <ReleaseName schedule={p.schedule} expected /></span>
                  {waitingReasons(p.schedule).map((reason) => <p key={reason}>{reason}</p>)}
                </>
              )}
            </HoldRecord>
          ))}
          {closed && (
            <HoldRecord label={REST_IS_GONE} undoes="closing the rest" who={closed} canUndo={closed.canUndo} busy={change.isPending}
              undoing={open === "undo-close"} onUndoing={(on) => setOpen(on ? "undo-close" : null)} onUndo={undo("warranty_closed")}>
              <p className="text-foreground tabular-nums">Will not come back: {amountOf(closed.percent, closed.amount)}</p>
              {closed.reason && <p className="break-words">{closed.reason}</p>}
            </HoldRecord>
          )}
        </ul>
      )}
      <WarrantyHistory history={hold.history} />
    </li>
  );
}
