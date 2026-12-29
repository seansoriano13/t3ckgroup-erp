import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DELIVERY_STATE, DELIVERY_STATE_LABELS } from "@/constants/deliveries";
import { formatManilaDateTime } from "@/lib/manilaDate";
import { describeDeliveryEvent, qtyLabel } from "@/utils/deliveryCheck";

const when = (value) => (value ? formatManilaDateTime(value) : "");

/** Who did what on a check, newest first. */
export function CheckHistory({ events }) {
  const [open, setOpen] = useState(false);
  if (!events?.length) return null;
  return (
    <div>
      <Button type="button" variant="ghost" size="sm" className="h-10 text-muted-foreground" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "Hide history" : "Show history"}
      </Button>
      {open && (
        <ul className="space-y-2 px-2.5 pt-1">
          {[...events].reverse().map((event) => (
            <li key={event.id} className="text-xs">
              <p className="break-words text-foreground">{describeDeliveryEvent(event)}</p>
              <p className="text-muted-foreground">
                {event.actor_name} · {when(event.created_at)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A saved check: how it ended, who saved it, and what went. */
export default function CheckSummary({ check }) {
  return (
    <li className="space-y-1.5 rounded-xl border border-border bg-card p-3">
      <p className="text-sm font-semibold text-foreground">
        Trip {check.trip}: {DELIVERY_STATE_LABELS[check.state]}
      </p>
      <p className="text-xs text-muted-foreground">
        {[check.saved_by_name, when(check.saved_at)].filter(Boolean).join(" · ")}
      </p>
      {check.state === DELIVERY_STATE.MISSING && check.missing_note && <p className="break-words text-sm">{check.missing_note}</p>}
      <ul className="space-y-0.5 text-sm">
        {check.lines.map((line) => (
          <li key={line.id} className="break-words">
            {line.description}
            <span className="text-muted-foreground tabular-nums">
              {" "}
              · {Number(line.going) > 0 ? qtyLabel(line.going, line.unit) : "not on this trip"}
              {line.missing ? " · missing" : ""}
            </span>
          </li>
        ))}
      </ul>
      <CheckHistory events={check.events} />
    </li>
  );
}
