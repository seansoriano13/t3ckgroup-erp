import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import PeoplePicker from "@/components/ui/PeoplePicker";
import { useEmployees } from "@/hooks/useEmployees";
import { useRecordParam } from "@/hooks/useRecordParam";
import { SELECTOR_TYPES } from "@/utils/resolvePeople";
import AccessGroupPicker from "@/components/access/AccessGroupPicker";
import { useChangeMember, useGroupRefusals } from "@/components/access/useAccess";
import { heldRights, levelLabel } from "@/components/access/accessGroups";
import SettingsCard from "../SettingsCard";
import SignOffLists from "./SignOffLists";
import AccessHistory from "./AccessHistory";

/** By person: their groups, what those let them open and which group gives it, their sign-off lists. */
export default function PersonAccess({ overview }) {
  const { recordId: personId, open } = useRecordParam("person");
  const employees = useEmployees();
  const person = (employees.data ?? []).find((e) => e.id === personId);

  return (
    <>
      <SettingsCard title="Person" description="Pick someone to see what they can open.">
        <div className="p-5">
          <PeoplePicker
            types={[SELECTOR_TYPES.EMPLOYEE]}
            single
            placeholder={person ? "Choose another person" : "Choose a person"}
            value={[]}
            onChange={([selector]) => selector && open(selector.id)}
          />
        </div>
      </SettingsCard>
      {personId && !person && !employees.isLoading && (
        <p className="text-sm text-muted-foreground">That person is not on the staff list.</p>
      )}
      {person && <Person key={person.id} person={person} overview={overview} />}
    </>
  );
}

function Person({ person, overview }) {
  const refusals = useGroupRefusals(person.id);
  const change = useChangeMember();
  const selected = new Set(overview.members.filter((m) => m.employeeId === person.id).map((m) => m.groupId));
  const rights = heldRights(overview.groups.filter((g) => selected.has(g.id)));

  return (
    <>
      <SettingsCard
        title={`${person.name}'s Access Groups`}
        description={[person.department, person.subDepartment].filter(Boolean).join(" · ")}
      >
        <div className="p-5">
          {refusals.isLoading ? (
            <PageLoading label="the groups" className="py-4" />
          ) : refusals.isError ? (
            <QueryError title="The groups could not be loaded." onRetry={() => refusals.refetch()} />
          ) : (
            <AccessGroupPicker
              groups={overview.groups}
              selected={selected}
              refusals={refusals.data}
              disabled={change.isPending}
              onToggle={(groupId, on) => change.mutate({ employeeId: person.id, groupId, on })}
            />
          )}
        </div>
      </SettingsCard>

      <SettingsCard title="What they can open" data-testid="access-rights">
        {rights.length === 0 ? (
          <p className="p-5 text-xs text-muted-foreground">No group gives them anything.</p>
        ) : (
          <ul className="divide-y divide-border">
            {rights.map((r) => (
              <li key={r.key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-5 py-3 text-sm">
                <span className="font-medium text-foreground">{r.label}</span>
                <span className="text-xs text-muted-foreground">
                  {levelLabel(r.level)} · from {r.from.join(", ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SignOffLists person={person} />
      <AccessHistory employeeId={person.id} />
    </>
  );
}
