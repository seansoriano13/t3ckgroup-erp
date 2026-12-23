import { useQuery } from "@tanstack/react-query";
import { commissionComputationService } from "../../../services/commissionComputationService";
import { formatManilaDateTime } from "../../../lib/manilaDate";

const DONE = { created: "Saved it", changed: "Changed it", deleted: "Deleted it" };

/** Who saved and changed one computation, when, from what to what. */
export default function ComputationHistory({ record }) {
  const { data: events = [] } = useQuery({
    queryKey: ["commissionComputationHistory", record.id],
    queryFn: () => commissionComputationService.history(record.id),
  });
  if (events.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-semibold text-foreground">Changes</p>
      <ul className="space-y-1">
        {events.map((e) => (
          <li key={e.id} className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{e.actor?.name ?? "Former employee"}</span> · {formatManilaDateTime(e.created_at)} · {DONE[e.action]}
            {e.changes.map((c) => (
              <span key={c.field} className="block pl-3">
                {c.field}: {c.old ?? "empty"} → {c.new ?? "empty"}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
