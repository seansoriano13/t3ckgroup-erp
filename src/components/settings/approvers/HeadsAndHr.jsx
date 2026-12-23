import { Link } from "react-router";

import { useEmployees } from "@/hooks/useEmployees";
import SettingsCard from "../SettingsCard";
import { isHrRow } from "../../../utils/personAccess";

function Group({ title, people }) {
  return (
    <div className="space-y-1.5" data-testid={`approvers-${title.toLowerCase()}`}>
      <p className="text-xs font-medium text-foreground">{title}</p>
      {people.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nobody yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {people.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 truncate">
                <span className="font-medium text-foreground">{p.name}</span>
                {p.department && <span className="text-muted-foreground"> · {p.department}</span>}
              </span>
              <Link to={`/hr/management?employee=${p.id}`} className="shrink-0 text-xs font-medium text-foreground underline underline-offset-2" aria-label={`Open ${p.name}`}>
                Open
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Department heads and HR, shown here and changed on the employee (#1512). Each links to that employee. */
export default function HeadsAndHr() {
  const { data: employees = [] } = useEmployees();
  const byName = (a, b) => (a.name ?? "").localeCompare(b.name ?? "");
  return (
    <SettingsCard title="Heads and HR" description="Set on the employee, not here.">
      <div className="grid gap-4 p-5 md:grid-cols-2">
        <Group title="Heads" people={employees.filter((e) => e.isHead).sort(byName)} />
        <Group title="HR" people={employees.filter(isHrRow).sort(byName)} />
      </div>
    </SettingsCard>
  );
}
