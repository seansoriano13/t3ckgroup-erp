import { useQuery } from "@tanstack/react-query";

import PageLoading from "@/components/ui/PageLoading";
import { accessService } from "@/services/accessService";
import { accessKeys } from "@/components/access/accessKeys";
import { formatDate } from "@/utils/formatDate.js";
import SettingsCard from "../SettingsCard";

const LOG_LIMIT = 50;

const Name = ({ children }) => <span className="font-medium text-foreground">{children}</span>;

/** What was done: a person put in or taken out of a group, or the group itself changed (old → new). */
function Change({ entry: { action, employeeName, groupName, detail } }) {
  const group = <Name>{groupName ?? "a deleted group"}</Name>;
  switch (action) {
    case "group_made":
      return <>made the {group} Access Group, giving {detail}</>;
    case "group_renamed":
      return <>renamed an Access Group: {detail}</>;
    case "group_described":
      return <>changed the description of {group}: {detail}</>;
    case "group_rights_changed":
      return <>changed what {group} gives: {detail}</>;
    case "group_removed":
      return <>removed the {group} Access Group, which gave {detail}</>;
    default:
      return (
        <>
          {action} <Name>{employeeName}</Name> {action === "added" ? "to" : "from"} {groupName ?? "a deleted group"}
        </>
      );
  }
}

/** Who changed whose access, and when, newest first. For one person when `employeeId` is given. */
export default function AccessHistory({ employeeId = null }) {
  const log = useQuery({ queryKey: accessKeys.log(employeeId), queryFn: () => accessService.getLog({ employeeId, limit: LOG_LIMIT }) });
  return (
    <SettingsCard
      title={employeeId ? "Their access history" : "Who changed access"}
      description={`The last ${LOG_LIMIT} changes, newest first.`}
      data-testid="access-history"
    >
      <div className="p-5">
        {log.isError ? (
          <p className="text-xs text-muted-foreground">The history could not be loaded.</p>
        ) : log.isLoading ? (
          <PageLoading label="the changes" className="py-4" />
        ) : (log.data ?? []).length === 0 ? (
          <p className="text-xs text-muted-foreground">No changes yet.</p>
        ) : (
          <ul className="space-y-1 text-xs text-muted-foreground">
            {log.data.map((entry) => (
              <li key={entry.id} data-testid="access-history-entry">
                <Name>{entry.actorName}</Name> <Change entry={entry} /> · {formatDate(entry.at)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}
