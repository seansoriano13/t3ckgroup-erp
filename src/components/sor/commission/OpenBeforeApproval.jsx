import { Link } from "react-router";
import { usePaging } from "../../../hooks/usePaging";
import { Button } from "../../ui/button";
import { TablePager } from "../../ui/TablePager";
import { Tooltip } from "../../ui/Tooltip";
import { openSorWindow } from "./openSorWindow";

const LINK = "shrink-0 text-xs font-medium text-foreground underline underline-offset-2";

/** The way to where one open thing is settled: the person's score, the Formula tab, or the SOR. */
function Way({ item, release }) {
  if (item.employee && item.kind.startsWith("kpi_")) {
    const to = `/sors/commission?${new URLSearchParams({ tab: "scores", cycle: release.coverageStart, person: item.employee.id })}`;
    return <Link to={to} className={LINK}>Open score</Link>;
  }
  if (["kpi_table", "kpi_grade_points", "negligence_rate", "sales_target", "sales_target_table"].includes(item.kind)) return <Link to="/sors/commission?tab=formula" className={LINK}>Formula tab</Link>;
  if (item.opportunityId) return <Button type="button" variant="link" size="xs" className="h-auto shrink-0 px-0" onClick={() => openSorWindow(item.opportunityId)}>Open SOR</Button>;
  return null;
}

/**
 * What still holds up the final approval of a Draft (#1908): the database lists it, and refuses the approval while
 * anything is on it. Someone who is not Regular is not on it: they are paid nothing. Nothing shows when it is empty.
 */
export default function OpenBeforeApproval({ release }) {
  const open = release.open ?? [];
  const paging = usePaging(open);
  if (open.length === 0) return null;

  return (
    <section aria-label="Before final approval" className="space-y-2">
      <Tooltip content="The Commission Final Approvers can approve the release once nothing is on this list. People who are not Regular are left out: they are paid nothing.">
        <h2 tabIndex={0} className="w-fit rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          Before final approval ({open.length})
        </h2>
      </Tooltip>
      <ul className="divide-y divide-border/60">
        {paging.rows.map((item) => (
          <li key={`${item.kind}-${item.employee?.id ?? ""}-${item.opportunityId ?? ""}-${item.text}`} className="flex items-start justify-between gap-3 py-2">
            <p className="min-w-0 text-sm text-foreground">{item.text}</p>
            <Way item={item} release={release} />
          </li>
        ))}
      </ul>
      <TablePager {...paging} noun="items" className="px-0" />
    </section>
  );
}
