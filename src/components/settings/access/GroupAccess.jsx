import { useState } from "react";
import { Lock, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import PeoplePicker from "@/components/ui/PeoplePicker";
import { SelectField } from "@/components/ui/SelectField";
import { Tooltip } from "@/components/ui/Tooltip";
import { useEmployees } from "@/hooks/useEmployees";
import { useRecordParam } from "@/hooks/useRecordParam";
import { SELECTOR_TYPES } from "@/utils/resolvePeople";
import { useChangeMember, useGroupRefusals, useRemoveGroup } from "@/components/access/useAccess";
import { inCardOrder, levelLabel, PROTECTED_GROUPS } from "@/components/access/accessGroups";
import { useAuth } from "@/context/AuthContext";
import { getPermissionContext } from "@/utils/permissions";
import SettingsCard from "../SettingsCard";
import GroupEditor from "./GroupEditor";

/** By group: what it gives and who is in it. A Super Admin also makes, changes and removes groups here. */
export default function GroupAccess({ overview }) {
  const { recordId: groupId, open, close } = useRecordParam("group");
  const { user } = useAuth();
  const { isSuperAdmin } = getPermissionContext(user);
  const [making, setMaking] = useState(false);
  const group = overview.groups.find((g) => g.id === groupId);

  return (
    <>
      <SettingsCard
        title="Access Group"
        description="Pick a group to see what it gives and who is in it."
        action={
          isSuperAdmin && (
            <Button type="button" variant="outline" size="sm" onClick={() => setMaking(true)}>
              <Plus size={14} aria-hidden /> New group
            </Button>
          )
        }
      >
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
      {group && <Group key={group.id} group={group} overview={overview} canEdit={isSuperAdmin} onRemoved={close} />}
      {making && <GroupEditor rights={overview.rights} onClose={() => setMaking(false)} onSaved={open} />}
    </>
  );
}

function Group({ group, overview, canEdit, onRemoved }) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const remove = useRemoveGroup();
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
      <SettingsCard
        title={`What ${group.name} gives`}
        description={group.description}
        action={canEdit && <GroupActions group={group} onEdit={() => setEditing(true)} onRemove={() => setRemoving(true)} />}
        data-testid="access-group-rights"
      >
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

      {editing && <GroupEditor group={group} rights={overview.rights} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        tone="destructive"
        title={`Remove the ${group.name} Access Group?`}
        description={
          members.length === 0
            ? "Nobody is in it."
            : `${members.length} ${members.length === 1 ? "person is" : "people are"} in it. They lose what only this group gives, at once.`
        }
        confirmLabel="Remove group"
        onConfirm={() => remove.mutate(group.id, { onSuccess: onRemoved })}
      />
    </>
  );
}

function GroupActions({ group, onEdit, onRemove }) {
  const locked = `The ${group.name} group cannot be removed, so nobody can be locked out.`;
  return (
    <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onEdit}>
        <Pencil size={14} aria-hidden /> Edit
      </Button>
      {PROTECTED_GROUPS.includes(group.key) ? (
        <Tooltip content={locked}>
          <span tabIndex={0} role="img" aria-label={`Locked: ${locked}`} className="inline-flex text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <Lock size={14} aria-hidden />
          </span>
        </Tooltip>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={onRemove}>
          <Trash2 size={14} aria-hidden /> Remove
        </Button>
      )}
    </div>
  );
}
