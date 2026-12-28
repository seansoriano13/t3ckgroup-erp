import { useState } from "react";
import { useParams } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { CloudOff, CloudUpload, Plus, CircleCheck } from "lucide-react";
import toast from "react-hot-toast";

import CheckSummary, { CheckHistory } from "../../components/deliveries/CheckSummary";
import DeliveryLine from "../../components/deliveries/DeliveryLine";
import MissingDialog from "../../components/deliveries/MissingDialog";
import { Button } from "../../components/ui/button";
import ConfirmDialog from "../../components/ui/ConfirmDialog";
import EmptyState from "../../components/ui/EmptyState";
import { Input } from "../../components/ui/input";
import PageLoading from "../../components/ui/PageLoading";
import PageShell from "../../components/ui/PageShell";
import QueryError from "../../components/ui/QueryError";
import RecordNotFound from "../../components/ui/RecordNotFound";
import WarningLine from "../../components/ui/WarningLine";
import { DELIVERY_STATE } from "../../constants/deliveries";
import { SYNC, useDeliveryCheck } from "../../hooks/useDeliveryCheck";
import { deliveryService } from "../../services/deliveryService";
import { qtyLabel, repairsElsewhere, repairsOnLine, stillToSend } from "../../utils/deliveryCheck";
import { cn } from "../../lib/utils";

const SYNC_SHOWN = {
  [SYNC.SENT]: { icon: CircleCheck, text: "Sent", tone: "text-green-11" },
  [SYNC.SENDING]: { icon: CloudUpload, text: "Sending…", tone: "text-muted-foreground" },
  [SYNC.WAITING]: { icon: CloudOff, text: "Saved on this phone, waiting for signal", tone: "text-amber-12" },
};

function SyncStatus({ sync }) {
  const { icon: Icon, text, tone } = SYNC_SHOWN[sync];
  return (
    <p role="status" className={cn("flex items-center justify-center gap-1.5 text-xs font-semibold", tone)}>
      <Icon size={14} aria-hidden="true" />
      {text}
    </p>
  );
}

function AddExtra({ onAdd }) {
  const [name, setName] = useState("");
  const [qty, setQty] = useState("1");
  const ready = name.trim() !== "" && Number(qty) > 0;
  const submit = (e) => {
    e.preventDefault();
    if (!ready || !onAdd({ description: name.trim(), going: Number(qty) })) return;
    setName("");
    setQty("1");
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-2" aria-label="Add something else">
      <Input aria-label="Something else to bring" placeholder="Something else to bring" containerClassName="min-w-0 flex-1" className="h-11 text-base" value={name} onChange={(e) => setName(e.target.value)} />
      <Input aria-label="How many" inputMode="decimal" containerClassName="w-16 shrink-0" className="h-11 text-center text-base" value={qty} onChange={(e) => setQty(e.target.value)} />
      <Button type="submit" variant="outline" className="size-11 shrink-0" aria-label="Add it" disabled={!ready}>
        <Plus size={18} />
      </Button>
    </form>
  );
}

function OpenCheck({ check, repairs, canWrite, sync, actions }) {
  const [missing, setMissing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const going = check.lines.filter((l) => Number(l.going) > 0);
  const staying = check.lines.filter((l) => !(Number(l.going) > 0));
  const ticked = going.filter((l) => l.ticked).length;
  const unticked = going.length - ticked;
  const locked = !canWrite || Boolean(check.pendingSave);
  const elsewhere = repairsElsewhere(check.lines, repairs);
  const allSet = () => (unticked > 0 ? setConfirming(true) : actions.save(DELIVERY_STATE.ALL_SET));

  return (
    <section className="space-y-3" aria-label={`Trip ${check.trip}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold">Trip {check.trip}</h2>
        <p className="text-sm font-semibold tabular-nums text-muted-foreground">
          {ticked} of {going.length} ticked
        </p>
      </div>
      {elsewhere.map((r, i) => (
        <WarningLine key={i}>
          Also in repair: {r.product}, {r.fault}
        </WarningLine>
      ))}

      {going.length === 0 && <EmptyState title="Nothing on this trip yet" description="Add what you are bringing below." className="py-8" />}
      <ul className="space-y-2">
        {going.map((line) => (
          <DeliveryLine
            key={line.id}
            line={line}
            repairs={repairsOnLine(line, repairs)}
            disabled={locked}
            onChange={(changes) => actions.changeLine(line, changes)}
            onPhoto={(file) => actions.addPhoto(line, file)}
          />
        ))}
      </ul>

      {staying.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-muted-foreground">Not going today</h3>
          <ul className="space-y-1">
            {staying.map((line) => (
              <li key={line.id} className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-border px-3 py-2">
                <span className="min-w-0 break-words text-sm text-muted-foreground">
                  {line.description} · {qtyLabel(stillToSend(line) ?? 1, line.unit)}
                </span>
                {!locked && (
                  <Button type="button" variant="outline" className="h-11 shrink-0" onClick={() => actions.changeLine(line, { going: stillToSend(line) ?? 1 })}>
                    Put back
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!locked && <AddExtra onAdd={actions.addExtra} />}
      <CheckHistory events={check.events} />

      <div className="sticky bottom-0 z-10 -mx-1 space-y-2 border-t border-border bg-background px-1 pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        <SyncStatus sync={sync} />
        {check.pendingSave ? (
          <p className="text-center text-sm font-semibold">
            Kept as {check.pendingSave.outcome === DELIVERY_STATE.ALL_SET ? "All set" : "Something is missing"}. It is sent when there is signal.
          </p>
        ) : (
          canWrite && (
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" className="h-12 whitespace-normal leading-tight" onClick={() => setMissing(true)}>
                Something is missing
              </Button>
              <Button type="button" className="h-12 text-base" onClick={allSet}>
                All set
              </Button>
            </div>
          )
        )}
      </div>

      <MissingDialog open={missing} onOpenChange={setMissing} lines={going} onSave={(answer) => actions.save(DELIVERY_STATE.MISSING, answer)} />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={unticked === 1 ? "1 line isn't ticked" : `${unticked} lines aren't ticked`}
        description="Save it as All set anyway?"
        confirmLabel="Save as All set"
        cancelLabel="Keep checking"
        onConfirm={() => actions.save(DELIVERY_STATE.ALL_SET)}
      />
    </section>
  );
}

/** "Check before leaving" (#2012): what goes out on this trip, ticked one by one. It blocks nothing. */
export default function DeliveryCheckPage() {
  const { opportunityId } = useParams();
  const delivery = useDeliveryCheck(opportunityId);
  const { data, checks, openCheck, sync, isPending, isError, refetch } = delivery;

  const start = useMutation({
    mutationFn: () => deliveryService.start(opportunityId),
    networkMode: "always",
    onSuccess: () => refetch(),
    onError: (error) =>
      toast.error(navigator.onLine === false ? "Starting a check needs a signal." : error.message.replace(/^delivery_\w+: /, "")),
  });

  const sor = data?.sor;
  const saved = checks.filter((c) => c.state !== DELIVERY_STATE.OPEN).reverse();

  return (
    <PageShell
      frame="narrow"
      title="Check before leaving"
      description={sor ? [sor.reference ?? sor.code, sor.title].filter(Boolean).join(" · ") : undefined}
    >
      {isPending ? (
        <PageLoading />
      ) : isError ? (
        <QueryError title="Could not open the check" onRetry={refetch} />
      ) : !data ? (
        <RecordNotFound recordType="delivery check" />
      ) : (
        <div className="space-y-6">
          {openCheck ? (
            <OpenCheck check={openCheck} repairs={data.repairs} canWrite={data.can_write} sync={sync} actions={delivery} />
          ) : (
            <>
              {sync !== SYNC.SENT && <SyncStatus sync={sync} />}
              {data.can_write ? (
                <Button type="button" className="h-12 w-full text-base" disabled={start.isPending} onClick={() => start.mutate()}>
                  {start.isPending ? "Starting…" : saved.length ? "Start the next check" : "Start the check"}
                </Button>
              ) : (
                saved.length === 0 && <EmptyState title="Nobody has checked this yet" />
              )}
            </>
          )}
          {saved.length > 0 && (
            <section className="space-y-2" aria-label="Saved checks">
              <h2 className="text-base font-semibold">Saved checks</h2>
              <ul className="space-y-2">
                {saved.map((check) => (
                  <CheckSummary key={check.id} check={check} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </PageShell>
  );
}
