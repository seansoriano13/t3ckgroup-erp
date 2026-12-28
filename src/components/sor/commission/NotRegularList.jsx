import { Link } from "react-router";
import { useAuth } from "../../../context/AuthContext";
import { usePaging } from "../../../hooks/usePaging";
import { getPermissionContext } from "../../../utils/permissions";
import StatusBadge from "../../StatusBadge";
import QueryError from "../../ui/QueryError";
import { TablePager } from "../../ui/TablePager";
import { Tooltip } from "../../ui/Tooltip";
import { employmentLabel, releaseName } from "./commissionView";
import { useNotRegular } from "./useNotRegular";

/**
 * Who on the Draft is not Regular, or has no status, so HR can fix it before the release is approved (#1902).
 * Names and statuses, no amounts. HR gets it on the Releases tab, which is all they see of a Draft; the full view
 * gets it inside the Draft (`release`), where the shares still count in the totals. Nothing when nobody is on it.
 */
export default function NotRegularList({ release }) {
  const { user } = useAuth();
  const { isHr, isSuperAdmin } = getPermissionContext(user);
  const { data, error, refetch } = useNotRegular();
  const people = data && (!release || data.id === release.id) ? data.people : [];
  const paging = usePaging(people);

  if (error) return <QueryError title="Couldn't load who is not Regular" onRetry={refetch} />;
  if (people.length === 0) return null;

  return (
    <section aria-label="Not Regular" className="space-y-2">
      <div>
        <Tooltip content={`Only people who are Regular on the day the release is approved are paid. The company keeps the rest.${release ? " Until then their shares are still in the totals here." : ""}`}>
          <h2 tabIndex={0} className="w-fit rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            Not Regular ({people.length})
          </h2>
        </Tooltip>
        <p className="text-xs text-muted-foreground">Not paid from {releaseName(data)} unless they are Regular when it is approved.</p>
      </div>
      <ul className="divide-y divide-border/60">
        {paging.rows.map((person) => (
          <li key={person.employee.id} aria-label={person.employee.name} className="flex flex-wrap items-center justify-between gap-2 py-2">
            {(isHr || isSuperAdmin) && !person.removed ? (
              <Link to={`/hr/management?employee=${person.employee.id}`} className="min-w-0 text-sm font-medium text-foreground underline underline-offset-2">
                {person.employee.name}
              </Link>
            ) : (
              <p className="min-w-0 text-sm font-medium text-foreground">{person.employee.name}</p>
            )}
            <StatusBadge label={employmentLabel(person)} theme={person.status || person.removed ? "gray" : "amber"} />
          </li>
        ))}
      </ul>
      <TablePager {...paging} noun="people" />
    </section>
  );
}
