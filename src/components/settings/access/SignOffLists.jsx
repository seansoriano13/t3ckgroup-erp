import { Info } from "lucide-react";

import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/Tooltip";
import LockHint from "@/components/access/LockHint";
import { useAuth } from "@/context/AuthContext";
import { getPermissionContext } from "@/utils/permissions";
import { APPROVER_GROUPS, APPROVER_LIST_LABELS, APPROVER_LIST_WHO, OTHER_APPROVER_LISTS } from "@/constants/approvers";
import { useApproverLists } from "../approvers/useApproverLists";
import SettingsCard from "../SettingsCard";

const LIST_KEYS = [...APPROVER_GROUPS.flatMap((g) => g.entries.flatMap((e) => e.lists)), ...OTHER_APPROVER_LISTS];

/**
 * The sign-off lists of Settings > Approvers, for one person. Only a Super Admin changes them
 * (the database refuses anyone else); HR sees the ones the person is on.
 */
export default function SignOffLists({ person }) {
  const { user } = useAuth();
  const { isSuperAdmin } = getPermissionContext(user);
  const { lists, isLoading, isError, refetch, save } = useApproverLists();
  const idsOn = (key) => (lists[key] ?? []).map((m) => m.employeeId);
  const keys = [...new Set([...LIST_KEYS, ...Object.keys(lists)])];
  const shown = isSuperAdmin ? keys : keys.filter((key) => idsOn(key).includes(person.id));

  const toggle = (listKey, on) => {
    const others = idsOn(listKey).filter((id) => id !== person.id);
    save.mutate({ listKey, employeeIds: on ? [...others, person.id] : others });
  };

  return (
    <SettingsCard
      title="Sign-off lists"
      description={isSuperAdmin ? "What they can approve. The same lists as Settings > Approvers." : "What they can approve."}
      action={!isSuperAdmin && <LockHint reason="Only a Super Admin changes these." size={14} />}
      data-testid="access-signoff-lists"
    >
      {isLoading ? (
        <PageLoading label="the sign-off lists" className="py-4" />
      ) : isError ? (
        <div className="p-5">
          <QueryError title="The sign-off lists could not be loaded." onRetry={refetch} />
        </div>
      ) : shown.length === 0 ? (
        <p className="p-5 text-xs text-muted-foreground">Not on any sign-off list.</p>
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((key) => {
            const label = APPROVER_LIST_LABELS[key] ?? key;
            return (
              <li key={key} className="flex items-center justify-between gap-3 px-5 py-3" data-testid={`access-list-${key}`}>
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
                  {label}
                  <Tooltip content={APPROVER_LIST_WHO[key]} side="right">
                    <span tabIndex={0} aria-label={`About ${label}`} className="shrink-0 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                      <Info size={13} />
                    </span>
                  </Tooltip>
                </span>
                {isSuperAdmin && (
                  <Switch
                    className="data-checked:bg-foreground data-checked:text-background"
                    checked={idsOn(key).includes(person.id)}
                    onCheckedChange={(on) => toggle(key, on)}
                    disabled={save.isPending}
                    aria-label={label}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SettingsCard>
  );
}
