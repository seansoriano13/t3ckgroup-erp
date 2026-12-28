import { useQuery } from "@tanstack/react-query";

import PageLoading from "@/components/ui/PageLoading";
import { ipasService } from "@/services/ipasService";
import { ipasSignerListLogKey } from "@/components/ipas/ipasKeys";
import { APPROVER_LIST_LABELS, APPROVER_LIST_PLACES } from "@/constants/approvers";
import { formatDate } from "@/utils/formatDate.js";
import SettingsCard from "../SettingsCard";

const LOG_LIMIT = 20;
const PREPOSITION = { added: "to", removed: "from", moved: "within" };

/** Who changed the lists, newest first (#1512). */
export default function ApproverLog() {
  const log = useQuery({ queryKey: ipasSignerListLogKey, queryFn: () => ipasService.getSignerListLog({ limit: LOG_LIMIT }) });
  return (
    <SettingsCard title="Who changed the lists" description={`The last ${LOG_LIMIT} changes, newest first.`} data-testid="approver-log">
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
              <li key={entry.id} data-testid="approver-log-entry">
                <span className="font-medium text-foreground">{entry.actorName ?? "Someone"}</span> {entry.action}{" "}
                <span className="font-medium text-foreground">{entry.employeeName ?? "someone"}</span> {PREPOSITION[entry.action]}{" "}
                {APPROVER_LIST_LABELS[entry.listKey] ?? entry.listKey}
                {entry.place ? ` (${APPROVER_LIST_PLACES[entry.listKey]?.[entry.place - 1]?.label})` : ""} · {formatDate(entry.at)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}
