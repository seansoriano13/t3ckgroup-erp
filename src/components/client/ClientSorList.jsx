import { Link, useLocation } from "react-router";
import { itemToRecordKey, withRecord } from "../../utils/recordLink";
import { formatLostReason, formatPHP } from "../../constants/sor";
import { formatDateOnly } from "../../utils/formatDate";
import { deliveryTiming } from "../../utils/clientPage";

// The line under a row: what matters in the list it is on.
function note(row, list, today) {
  if (list === "lost") return formatLostReason({ lost_reason: row.lostReason, lost_reason_code: row.lostReasonCode });
  if (list === "delivered") {
    return [row.deliveredOn && `Delivered ${formatDateOnly(row.deliveredOn)}`, deliveryTiming(row.deadline, row.deliveredOn)]
      .filter(Boolean)
      .join(" · ");
  }
  if (list === "deliveries" && row.deadline) {
    const late = deliveryTiming(row.deadline, today);
    return `Due ${formatDateOnly(row.deadline)}${late.endsWith("late") ? ` · ${late}` : ""}`;
  }
  if (list === "retention") {
    if (row.releaseHidden) return "";
    return row.releaseDate ? `Can be collected from ${formatDateOnly(row.releaseDate)}` : "No release date yet";
  }
  if (list === "collections") return row.notRecorded ? "Nothing about collection was recorded" : "Full Collection not ticked";
  return "";
}

/** One page of a client's SORs. A row opens the SOR over this page. */
export default function ClientSorList({ rows, list, today }) {
  const location = useLocation();
  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => {
        const search = withRecord(new URLSearchParams(location.search), itemToRecordKey({ id: row.id, type: "OPPORTUNITY" }));
        const detail = note(row, list, today);
        return (
          <li key={row.id}>
            <Link
              to={{ search: `?${search}` }}
              className="flex flex-col gap-1 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
            >
              <span className="min-w-0">
                <span className="mr-2 font-mono text-xs font-bold text-muted-foreground">{row.sorCode}</span>
                <span className="text-sm font-semibold break-words text-foreground">{row.projectTitle}</span>
                <span className="block text-xs text-muted-foreground">
                  {[row.salesReference, row.stageName].filter(Boolean).join(" · ")}
                </span>
                {detail && <span className="block text-xs break-words text-foreground">{detail}</span>}
              </span>
              {row.notRecorded ? (
                <span className="shrink-0 text-sm text-muted-foreground">Not recorded</span>
              ) : (
                row.amount != null && (
                  <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-foreground">{formatPHP(row.amount)}</span>
                )
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
