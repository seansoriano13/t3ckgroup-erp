import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { floorLabel } from "@/utils/facilityStatus";
import AreaRow from "./AreaRow";

const BOX = "divide-y divide-border overflow-hidden rounded-xl border border-border bg-card";

/** Floors in order, the areas with no floor last; each keeps the list order. */
function byFloor(entries) {
  const floors = new Map();
  for (const entry of entries) {
    const floor = entry.area.floor ?? null;
    if (!floors.has(floor)) floors.set(floor, []);
    floors.get(floor).push(entry);
  }
  return [...floors].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
}

/**
 * The areas of one day by floor. `entries` are `{ area, row, status }`; those
 * not due that day sit in a group that starts closed. `rowProps(area)` gives
 * the rest of a row.
 */
export default function AreaList({ entries, rowProps }) {
  const [showNotDue, setShowNotDue] = useState(false);
  const due = entries.filter((e) => e.status !== "not_due");
  const notDue = entries.filter((e) => e.status === "not_due");
  const rows = (list) => list.map((e) => <AreaRow key={e.area.id} {...e} {...rowProps(e.area)} />);

  return (
    <div className="space-y-4">
      {byFloor(due).map(([floor, list]) => (
        <section key={floor ?? "none"} aria-label={floorLabel(floor)} className="space-y-1.5">
          <h2 className="text-sm font-semibold text-foreground">{floorLabel(floor)}</h2>
          <ul className={BOX}>{rows(list)}</ul>
        </section>
      ))}
      {notDue.length > 0 && (
        <section className="space-y-1.5">
          <Button
            type="button"
            variant="ghost"
            aria-expanded={showNotDue}
            onClick={() => setShowNotDue((open) => !open)}
            className="h-11 w-full justify-start gap-2 px-1 text-sm font-semibold text-muted-foreground"
          >
            {showNotDue ? <ChevronDown /> : <ChevronRight />}
            Not due today ({notDue.length})
          </Button>
          {showNotDue && <ul className={BOX}>{rows(notDue)}</ul>}
        </section>
      )}
    </div>
  );
}
