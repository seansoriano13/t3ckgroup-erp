import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import ExpectedArrivalDialog from "./ExpectedArrivalDialog";
import { ipasKey, markIpasListStale } from "./ipasKeys";
import { ipasArrivalService } from "@/services/ipasArrivalService";
import { daysPastLabel, hasArrived, lateDays, needsArrivalAsk, odooArrivalDay } from "@/utils/expectedArrival";
import { shortDay } from "@/utils/ipasSummary";

/**
 * The expected arrival day on an IPAS record (#2004): the day, its past changes, and the
 * question when there is none on the way or the day has passed. `canSet` is the people who
 * set the Status, on an open IPAS; the database decides in the end.
 */
export default function IpasExpectedArrival({ ipas, canSet = false }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [closedFor, setClosedFor] = useState(null);

  const { data: changes = [] } = useQuery({
    queryKey: [...ipasKey(ipas.id), "arrivals", ipas.expected_on ?? null],
    queryFn: () => ipasArrivalService.history(ipas.id),
  });

  const arrived = hasArrived(ipas);
  const expected = ipas.expected_on ?? null;
  if (ipas.state === "cancelled" || (!expected && (arrived || !ipas.status))) return null;

  const late = lateDays(ipas);
  // Closing the question keeps it closed for this status and day.
  const askKey = `${ipas.id}:${ipas.status}:${expected}`;
  const asking = canSet && !arrived && needsArrivalAsk(ipas) && closedFor !== askKey;
  const settable = canSet && !arrived && ipas.state === "open";

  const after = () => Promise.all([markIpasListStale(queryClient), queryClient.invalidateQueries({ queryKey: ipasKey(ipas.id) })]);
  const save = async (day, reason) => {
    await ipasArrivalService.set(ipas.id, day, reason);
    toast.success(`Expected on ${shortDay(day)}.`);
    await after();
  };
  const skip = async () => {
    await ipasArrivalService.skip(ipas.id);
    await after();
  };
  const close = () => {
    setEditing(false);
    setClosedFor(askKey);
  };

  return (
    <div className="space-y-1 text-sm" data-testid="ipas-expected-arrival">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold text-muted-foreground">Expected</span>
        <span className={late ? "font-semibold text-destructive" : "text-foreground"}>{expected ? shortDay(expected) : "No date"}</span>
        {late > 0 && <span className="text-destructive">· {daysPastLabel(late)}</span>}
        {settable && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {expected ? "Change date" : "Set date"}
          </Button>
        )}
      </p>
      {changes.length > 0 && changes.some((c) => c.old_on) && (
        <ul className="space-y-0.5 text-xs text-muted-foreground" aria-label="Past expected days">
          {changes
            .filter((change) => change.old_on)
            .map((change) => (
              <li key={change.id}>
                {shortDay(change.old_on)} → {shortDay(change.new_on)} · {change.reason}
                {change.changer?.name ? ` · ${change.changer.name}` : ""}
              </li>
            ))}
        </ul>
      )}
      <ExpectedArrivalDialog
        open={settable && (editing || asking)}
        onClose={close}
        number={ipas.number}
        current={expected}
        late={late > 0}
        odooDay={odooArrivalDay(ipas)}
        onSave={save}
        onSkip={asking ? skip : null}
      />
    </div>
  );
}
