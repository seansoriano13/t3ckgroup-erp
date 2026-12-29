import Avatar from "../../Avatar";
import { formatPHP } from "../../../constants/sor";
import { formatPercent } from "./commissionView";

/**
 * The total of a person's own Commission Department(s), and for its head each person in it (#1903).
 * `departments` is `[{ name, amount, people? }]`; a person is `{ employee, amount, position?, percent? }`.
 * The database sends no one else's amount, so this shows whatever is there.
 */
export default function DepartmentTotals({ departments, hint, title = "Your department", headingLevel: Heading = "h3" }) {
  if (!departments?.length) return null;
  return (
    <section aria-label={title} className="space-y-1">
      <Heading className="text-sm font-semibold text-foreground" title={hint}>{title}</Heading>
      {departments.map((d) => (
        <div key={d.name}>
          <p className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
            <span className="min-w-0 text-muted-foreground">{d.name} total</span>
            <span className="font-medium tabular-nums text-foreground">{formatPHP(d.amount)}</span>
          </p>
          {d.people?.length > 0 && (
            <ul aria-label={`People in ${d.name}`} className="divide-y divide-border/60 border-t border-border/60">
              {d.people.map((p) => (
                <li key={`${p.employee.id}-${p.position ?? ""}`} className="flex items-center justify-between gap-4 py-2">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Avatar employeeId={p.employee.id} name={p.employee.name} src={p.employee.avatar_path} size="sm" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm text-foreground">{p.employee.name}</span>
                      {p.position && <span className="block text-xs text-muted-foreground">{p.position} · {formatPercent(p.percent)}</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm tabular-nums text-foreground">{formatPHP(p.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
