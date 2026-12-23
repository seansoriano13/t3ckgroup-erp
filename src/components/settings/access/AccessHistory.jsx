import { useQuery } from "@tanstack/react-query";

import PageLoading from "@/components/ui/PageLoading";
import { accessService } from "@/services/accessService";
import { accessKeys } from "@/components/access/accessKeys";
import { formatDate } from "@/utils/formatDate.js";
import SettingsCard from "../SettingsCard";

const LOG_LIMIT = 50;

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
                <span className="font-medium text-foreground">{entry.actorName}</span> {entry.action}{" "}
                <span className="font-medium text-foreground">{entry.employeeName}</span> {entry.action === "added" ? "to" : "from"}{" "}
                {entry.groupName ?? "a deleted group"} · {formatDate(entry.at)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}
