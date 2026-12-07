import { useQuery } from "@tanstack/react-query";

import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { approvalSettingsService } from "@/services/approvalSettingsService";
import { APPROVER_GROUPS, MODULE_TITLES, OTHER_APPROVER_LISTS } from "@/constants/approvers";
import SettingsCard from "../SettingsCard";
import ApproverList from "./ApproverList";
import ApprovalSteps from "./ApprovalSteps";
import { approvalTypesKey } from "./approvalKeys";
import ApproverLog from "./ApproverLog";
import HeadsAndHr from "./HeadsAndHr";
import { useApproverLists } from "./useApproverLists";

/** Entries for the Approval types the screen was not told about: they appear by themselves, under their module. */
function withUnlistedTypes(types) {
  const named = new Set(APPROVER_GROUPS.flatMap((g) => g.entries.map((e) => e.typeKey).filter(Boolean)));
  const groups = APPROVER_GROUPS.map((g) => ({ ...g, entries: [...g.entries] }));
  for (const type of types.filter((t) => !named.has(t.key))) {
    let group = groups.find((g) => g.module === type.module);
    if (!group) {
      group = { module: type.module, title: MODULE_TITLES[type.module] ?? type.module.charAt(0).toUpperCase() + type.module.slice(1), entries: [] };
      groups.push(group);
    }
    const lists = [...new Set(type.steps.filter((s) => s.whoKind === "list").map((s) => s.whoRef))];
    group.entries.push({ key: type.key, label: type.label, typeKey: type.key, lists });
  }
  return groups;
}

/**
 * Settings > Approvers (#1512, spec #1508): one screen for who approves what, Super Admins only.
 * Every Approval type by module with its lists and, once Live, its steps; the lists that are not approvers
 * under Other lists; Heads and HR, with a link to each employee. It does not wait for the switch: a type
 * that is not Live shows its lists only.
 */
export default function ApproversSettings() {
  const { lists, isLoading, isError, refetch, save } = useApproverLists();
  const types = useQuery({ queryKey: approvalTypesKey, queryFn: () => approvalSettingsService.getTypes() });

  if (isLoading || types.isLoading) return <PageLoading label="the approvers" />;
  if (isError || types.isError) return <QueryError title="The approvers could not be loaded." onRetry={() => { refetch(); types.refetch(); }} />;

  const typeByKey = Object.fromEntries((types.data ?? []).map((t) => [t.key, t]));
  const onChange = (listKey, employeeIds) => save.mutate({ listKey, employeeIds });
  const renderList = (listKey) => <ApproverList key={listKey} listKey={listKey} members={lists[listKey] ?? []} onChange={onChange} disabled={save.isPending} />;

  return (
    <div className="space-y-6" data-testid="approvers-settings">
      {withUnlistedTypes(types.data ?? []).map((group) => (
        <SettingsCard key={group.module} title={group.title} data-testid={`approvers-group-${group.module}`}>
          <div className="divide-y divide-border">
            {group.entries.map((entry) => {
              const type = entry.typeKey ? typeByKey[entry.typeKey] : undefined;
              return (
                <div key={entry.key} className="space-y-3 p-5" data-testid={`approver-entry-${entry.key}`}>
                  <h3 className="text-sm font-semibold text-foreground">{entry.label}</h3>
                  {type?.mode === "live" && <ApprovalSteps type={type} />}
                  <div className="grid gap-4 md:grid-cols-2">{entry.lists.map(renderList)}</div>
                </div>
              );
            })}
          </div>
        </SettingsCard>
      ))}

      <SettingsCard title="Other lists" data-testid="approvers-other-lists">
        <div className="grid gap-4 p-5 md:grid-cols-2">{OTHER_APPROVER_LISTS.map(renderList)}</div>
      </SettingsCard>

      <HeadsAndHr />
      <ApproverLog />
    </div>
  );
}
