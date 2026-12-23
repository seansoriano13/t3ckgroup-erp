import { useQuery } from "@tanstack/react-query";
import { commissionService } from "../../../services/commissionService";
import { formatManilaDateTime } from "../../../lib/manilaDate";
import { holderDays } from "../../../utils/commissionHolders";
import { formatPHP } from "../../../constants/sor";
import { formatContractDate, formatPercent } from "./commissionView";
import { levelLabel } from "./negligence/negligenceView";

/** "Ana Cruz 60% (until Jun 30, 2026)": the days only where the holder has some. */
const describeOne = (v) => {
  // What a grade is worth in a KPI Score (#1906).
  if (v.grade) return `grade ${v.grade} is ${v.points}`;
  // The KPI table and the day cuts start (#1908).
  if ("keep" in v) return `${v.from} to ${v.to} ${v.keep == null ? "decided per person" : `pays ${v.keep}%`}`;
  // What a decided Negligence Case takes off (#1910).
  if (v.level) return `${levelLabel(v.level)} ${formatPercent(v.percent)}`;
  if (v.startsOn) return formatContractDate(v.startsOn);
  // The sales target of a year and its deduction table (#1911).
  if ("target" in v) return formatPHP(v.target);
  if ("take" in v) return `${v.from}% to ${v.to}% takes off ${v.take}%`;
  const days = holderDays(v);
  return `${v.name}${v.percent == null ? "" : ` ${formatPercent(v.percent)}`}${days && ` (${days})`}`;
};
const describe = (values, empty) => (values.length === 0 ? empty : values.map(describeOne).join(", "));

/**
 * Who changed Position Holders, a department's manager position, what a grade is worth, the KPI table, the day cuts start,
 * the negligence rates, the sales target and its deduction table (and, on an SOR, its own Department Allocation),
 * when, from what to what. The database gives it to the full view only.
 */
export default function ChangeHistory({ opportunityId = null }) {
  const { data: changes = [] } = useQuery({
    queryKey: ["commissionChanges", opportunityId ?? "company"],
    queryFn: () => commissionService.listCommissionChanges(opportunityId),
  });
  if (changes.length === 0) return null;
  const empty = (c) => (c.subject === "manager_position" ? "none" : ["grade_points", "kpi_bands", "negligence_rates", "sales_target", "sales_target_bands"].includes(c.subject) ? "not set" : opportunityId ? "company set" : "no one");

  return (
    <div className="space-y-1">
      <p className="text-xs font-semibold text-foreground">Changes</p>
      <ul className="space-y-1">
        {changes.map((c) => (
          <li key={c.id} className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{c.actor?.name ?? "The system"}</span> · {formatManilaDateTime(c.created_at)} · {c.label}:{" "}
            {describe(c.old_value, empty(c))} → {describe(c.new_value, empty(c))}
          </li>
        ))}
      </ul>
    </div>
  );
}
