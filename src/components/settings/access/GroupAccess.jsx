import { Lock } from "lucide-react";

import PeoplePicker from "@/components/ui/PeoplePicker";
import { SelectField } from "@/components/ui/SelectField";
import { Tooltip } from "@/components/ui/Tooltip";
import { useEmployees } from "@/hooks/useEmployees";
import { useRecordParam } from "@/hooks/useRecordParam";
import { SELECTOR_TYPES } from "@/utils/resolvePeople";
import { useChangeMember, useGroupRefusals } from "@/components/access/useAccess";
import { inCardOrder, levelLabel } from "@/components/access/accessGroups";
import SettingsCard from "../SettingsCard";

/** By group: what it gives and who is in it. */
export default function GroupAccess({ overview }) {
  const { recordId: groupId, open } = useRecordParam("group");
  const group = overview.groups.find((g) => g.id === groupId);

  return (
    <>
      <SettingsCard title="Access Group" description="Pick a group to see what it gives and who is in it.">
        <div className="p-5">
          <SelectField
            aria-label="Access Group"
            placeholder="Choose a group"
            value={group?.id ?? ""}
            onChange={open}
            options={inCardOrder(overview.groups).map((g) => ({ value: g.id, label: g.name }))}
          />
        </div>
      </SettingsCard>
      {group && <Group key={group.id} group={group} overview={overview} />}
    </>
  );
}

function Group({ group, overview }) {
  // What holds for this group whoever the person is; the rule about one's own access is the database's to say.
  const refusals = useGroupRefusals(null);
  const change = useChangeMember();
  const { data: employees = [] } = useEmployees();
  const refusal = refusals.data?.[group.id];
  const staff = new Set(employees.map((e) => e.id));
  const members = overview.members.filter((m) => m.groupId === group.id && staff.has(m.employeeId)).map((m) => m.employeeId);

  const onChange = (selectors) => {
    const next = selectors.map((s) => s.id);
    for (const id of next.filter((id) => !members.includes(id))) change.mutate({ employeeId: id, groupId: group.id, on: true });
    for (const id of members.filter((id) => !next.includes(id))) change.mutate({ employeeId: id, groupId: group.id, on: false });
  };

  return (
    <>
      <SettingsCard title={`What ${group.name} gives`} data-testid="access-group-rights">
        {group.rights.length === 0 ? (
          <p className="p-5 text-xs text-muted-foreground">Gives nothing yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {group.rights.map((r) => (
              <li key={r.key} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="font-medium text-foreground">{r.label}</span>
                <span className="text-xs text-muted-foreground">{levelLabel(r.level)}</span>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="People in it" data-testid="access-group-people">
        <div className="space-y-1.5 p-5">
          <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            {members.length} {members.length === 1 ? "person" : "people"}
            {refusal && (
              <Tooltip content={refusal}>
                <span tabIndex={0} role="img" aria-label={`Locked: ${refusal}`} className="inline-flex text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                  <Lock size={13} aria-hidden />
                </span>
              </Tooltip>
            )}
          </p>
          <PeoplePicker
            types={[SELECTOR_TYPES.EMPLOYEE]}
            placeholder="Add person"
            disabled={change.isPending || refusals.isLoading || Boolean(refusal)}
            value={members.map((id) => ({ type: SELECTOR_TYPES.EMPLOYEE, id }))}
            onChange={onChange}
          />
          {members.length === 0 && <p className="text-xs text-muted-foreground">Nobody yet.</p>}
        </div>
      </SettingsCard>
    </>
  );
}
