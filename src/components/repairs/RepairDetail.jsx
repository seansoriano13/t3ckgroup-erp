import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { SlideOverBody, SlideOverFooter } from "@/components/ui/SlideOver";
import { REPAIR_STATE } from "@/constants/repairs";
import { repairService } from "@/services/repairService";
import { formatPreparedAt } from "@/utils/preparedAt";
import { listDate } from "@/utils/listDates";
import { daysLabel, daysWaiting, describeRepairEvent, forLabel, repairStateLabel } from "@/utils/repairs";

import CloseDialog from "./CloseDialog";
import NextFields from "./NextFields";
import RepairPhotos from "./RepairPhotos";
import { repairKeys } from "./repairKeys";
import { useRepairAction } from "./useRepairAction";

const caption = "text-label font-bold uppercase tracking-wider text-muted-foreground";
const day = (value) => listDate(value) || value;

function Fact({ label, children, wide = false }) {
  return (
    <div className={wide ? "col-span-2 min-w-0" : "min-w-0"}>
      <dt className={caption}>{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

const nextOf = (item) => ({ holderId: item.holderId ?? null, nextStep: item.nextStep ?? "", nextDate: item.nextDate ?? "" });

/** Keyed by what is saved, so a save or someone else's change refills the fields. */
function NextForm({ item }) {
  const [value, setValue] = useState(() => nextOf(item));
  const { busy, run } = useRepairAction();
  const saved = nextOf(item);
  const changed =
    value.holderId !== saved.holderId || value.nextStep.trim() !== saved.nextStep || value.nextDate !== saved.nextDate;

  const submit = (e) => {
    e.preventDefault();
    if (changed) run(() => repairService.setNext(item.id, value), "Saved.");
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <NextFields value={value} onChange={setValue} holderName={item.holderName} />
      <Button type="submit" size="sm" disabled={!changed || busy}>
        Save next step
      </Button>
    </form>
  );
}

function History({ repairId }) {
  const { data = [], isError } = useQuery({ queryKey: repairKeys.events(repairId), queryFn: () => repairService.events(repairId) });
  return (
    <section className="space-y-2" aria-label="History">
      <h3 className={caption}>History</h3>
      {isError && <p className="text-sm text-destructive">The history could not be loaded.</p>}
      <ul className="space-y-2">
        {data.map((event) => (
          <li key={event.id} className="text-sm">
            <p className="break-words text-foreground">{describeRepairEvent(event, day)}</p>
            <p className="text-xs text-muted-foreground">
              {event.actor?.name ?? "The system"} · {formatPreparedAt(event.created_at)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The slide-over's body and footer for one item. */
export default function RepairDetail({ item, canWrite }) {
  const navigate = useNavigate();
  const [closing, setClosing] = useState(false);
  const { busy, run } = useRepairAction();
  const open = item.state === REPAIR_STATE.OPEN;

  return (
    <>
      <SlideOverBody>
        {open && item.ratedGoodAt && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-green-8 bg-green-3 px-3 py-2 text-sm text-green-11">
            <span className="font-semibold">Now rated good. Close it if the work is done.</span>
            {canWrite && (
              <Button size="sm" variant="outline" onClick={() => setClosing(true)}>
                Close it
              </Button>
            )}
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
          <Fact label="What is wrong" wide>
            {item.fault}
          </Fact>
          <Fact label="Quantity">
            {item.quantity == null ? "Count it first" : `${item.quantity} ${item.unit ?? ""}`}
          </Fact>
          <Fact label="Days waiting">{daysLabel(daysWaiting(item))}</Fact>
          <Fact label="For" wide>
            {forLabel(item)}
          </Fact>
          <Fact label="Transmittal">
            {item.transmittalId ? (
              <Button variant="link" className="h-auto p-0 text-sm" onClick={() => navigate(`/purchasing/transmittals/${item.transmittalId}`)}>
                {item.transmittalNumber ?? "Open"}
              </Button>
            ) : (
              `Added by hand${item.addedByName ? ` by ${item.addedByName}` : ""}`
            )}
          </Fact>
          <Fact label="IPAS">
            {item.ipasId ? [item.ipasNumber, item.poNumber].filter(Boolean).join(" · ") || "Yes" : "None"}
          </Fact>
          {!open && (
            <Fact label={`Closed as ${repairStateLabel(item.state)}`} wide>
              {item.closingNote}
              <span className="block text-xs text-muted-foreground">
                {[item.closedByName, formatPreparedAt(item.closedAt)].filter(Boolean).join(" · ")}
              </span>
            </Fact>
          )}
          {(!canWrite || !open) && (
            <>
              <Fact label="Who has it">{item.holderName ?? "Nobody yet"}</Fact>
              <Fact label="Day">{item.nextDate ? day(item.nextDate) : "None"}</Fact>
              <Fact label="Next step" wide>
                {item.nextStep ?? "None"}
              </Fact>
            </>
          )}
        </dl>

        {canWrite && open && (
          <NextForm key={`${item.id}:${item.holderId}:${item.nextStep}:${item.nextDate}`} item={item} />
        )}

        <RepairPhotos key={item.id} item={item} canAdd={canWrite && open} />
        <History repairId={item.id} />
      </SlideOverBody>

      {canWrite && (
        <SlideOverFooter>
          <div className="flex justify-end">
            {open ? (
              <Button onClick={() => setClosing(true)}>Close item</Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => run(() => repairService.reopen(item.id), "Item reopened.")}>
                Reopen
              </Button>
            )}
          </div>
        </SlideOverFooter>
      )}
      {closing && open && <CloseDialog item={item} onClose={() => setClosing(false)} />}
    </>
  );
}
