import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ArrowDown, ArrowUp, Pencil, Plus } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import TabGroup from "../ui/TabGroup";
import { SelectField } from "../ui/SelectField";
import PageLoading from "../ui/PageLoading";
import QueryError from "../ui/QueryError";
import StatusBadge from "../StatusBadge";
import { Tooltip } from "../ui/Tooltip";
import WhyMark from "../accreditation/WhyMark";
import EditValueDialog from "../ipas/EditValueDialog";
import { accreditationKeys } from "../accreditation/accreditationKeys";
import { ACCREDITATION_GROUPS, APPLICANT_KINDS, APPLICANT_KIND_LABELS } from "../../constants/accreditation";
import {
  PAPER_NAME_MAX,
  accreditationSettingsService,
  paperMark,
  paperMarks,
} from "../../services/accreditationSettingsService";

const MARK_OPTIONS = [
  { value: "not_asked", label: "Not asked" },
  { value: "optional", label: "Optional" },
  { value: "required", label: "Required" },
];
/** A staff-only paper never blocks the applicant, so it is never Required. */
const STAFF_MARK_OPTIONS = MARK_OPTIONS.filter((o) => o.value !== "required");
const GROUP_OPTIONS = ACCREDITATION_GROUPS.map((g) => ({ value: String(g.no), label: g.short }));
/** Tax & Financial holds bank and tax papers: moving one into or out of it is a Super Admin's (the database refuses). */
const LOCKED_GROUP = 2;
const GROUP_LOCK_WHY = `Only a Super Admin can move a paper into or out of ${ACCREDITATION_GROUPS[LOCKED_GROUP - 1].short}.`;
const PURCHASING_GROUP_OPTIONS = GROUP_OPTIONS.map((o) => ({ ...o, disabled: o.value === String(LOCKED_GROUP) }));
const NEW_MARKS = { supplier: "optional", construction_supplier: "optional" };

/**
 * Settings > Purchasing > Accreditation Documents (#1554): one group's papers at a time. Add, rename,
 * reorder, move to another group, mark what each applicant kind is asked, and retire. Papers are never
 * deleted. A submitted application keeps the papers it was asked for; a Draft follows this list.
 */
export default function AccreditationDocumentsSettings({ isSuperAdmin = false }) {
  const queryClient = useQueryClient();
  const [group, setGroup] = useState(1);
  const [label, setLabel] = useState("");
  const [marks, setMarks] = useState(NEW_MARKS);
  const [renaming, setRenaming] = useState(null);

  const { data: types = [], isLoading, isError, refetch } = useQuery({
    queryKey: accreditationKeys.documentTypes,
    queryFn: () => accreditationSettingsService.listTypes(),
  });
  const papers = types.filter((t) => t.group_no === group);

  const changed = () => queryClient.invalidateQueries({ queryKey: accreditationKeys.documentTypes });
  const failed = (error) => toast.error(error?.message || "Could not save the paper.");
  const save = (mutationFn, done) => ({
    mutationFn,
    onSuccess: (row) => {
      if (done) toast.success(done(row));
      changed();
    },
    onError: failed,
  });

  const add = useMutation(
    save(
      () => {
        const sides = APPLICANT_KINDS.reduce((type, kind) => ({ ...type, ...paperMarks(type, kind, marks[kind]) }), {
          asked_of: [],
          required_for: [],
        });
        return accreditationSettingsService.add({ label, group_no: group, ...sides });
      },
      (row) => {
        setLabel("");
        return `${row.label} added.`;
      },
    ),
  );
  const rename = useMutation(save(({ id, value }) => accreditationSettingsService.rename(id, value), () => "Renamed."));
  const change = useMutation(save(({ id, changes }) => accreditationSettingsService.change(id, changes), () => "Saved."));
  const toGroup = useMutation(save(({ id, value }) => accreditationSettingsService.moveToGroup(id, value), () => "Saved."));
  const toggle = useMutation(
    save(
      ({ id, active }) => accreditationSettingsService.change(id, { active }),
      (row) => (row.active ? `${row.label} is asked for again.` : `${row.label} retired. Submitted applications keep it.`),
    ),
  );
  const move = useMutation(save(({ id, by }) => accreditationSettingsService.move(id, by)));

  const busy = [add, rename, change, toGroup, toggle, move].some((m) => m.isPending);

  if (isLoading) return <PageLoading label="the papers" />;
  if (isError) return <QueryError title="The papers could not be loaded." onRetry={refetch} />;

  return (
    <div className="space-y-4" data-testid="accreditation-documents-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabGroup
          variant="pill"
          size="sm"
          activeTab={group}
          onChange={setGroup}
          tabs={ACCREDITATION_GROUPS.map((g) => ({ value: g.no, label: g.short }))}
        />
        <WhyMark
          label="Retiring"
          why="A retired paper is no longer asked for. Submitted applications keep the papers they were asked for. Papers are never deleted."
        />
      </div>

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && label.trim()) add.mutate();
        }}
      >
        <div className="min-w-0 basis-full">
          <Input
            value={label}
            maxLength={PAPER_NAME_MAX}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Add a paper"
            aria-label="New paper"
          />
        </div>
        {APPLICANT_KINDS.map((kind) => (
          <span key={kind} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {APPLICANT_KIND_LABELS[kind]}
            <SelectField
              options={MARK_OPTIONS}
              value={marks[kind]}
              onChange={(value) => setMarks((m) => ({ ...m, [kind]: value }))}
              className="w-auto data-[size=default]:h-10"
              aria-label={`New paper: ${APPLICANT_KIND_LABELS[kind]}`}
            />
          </span>
        ))}
        <Button type="submit" className="gap-1.5" disabled={busy || label.trim() === ""}>
          <Plus size={14} />
          Add
        </Button>
      </form>

      {papers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          No papers in this group yet.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {papers.map((type, index) => (
            <li
              key={type.id}
              data-testid="accreditation-type-row"
              className={`flex flex-wrap items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5 ${type.active ? "" : "bg-muted/30"}`}
            >
              <div className="flex shrink-0 sm:flex-col">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${type.label} up`}
                  disabled={busy || index === 0}
                  onClick={() => move.mutate({ id: type.id, by: -1 })}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${type.label} down`}
                  disabled={busy || index === papers.length - 1}
                  onClick={() => move.mutate({ id: type.id, by: 1 })}
                >
                  <ArrowDown />
                </Button>
              </div>

              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span
                  className={`min-w-0 break-words text-[13px] font-medium ${
                    type.active ? "text-foreground" : "text-muted-foreground line-through"
                  }`}
                >
                  {type.label}
                </span>
                {!type.active && <StatusBadge theme="mauve" label="Retired" />}
                {type.staff_only && <StatusBadge theme="blue" label="Staff only" />}
              </div>

              <Button variant="ghost" size="icon-xs" aria-label={`Rename ${type.label}`} onClick={() => setRenaming(type)}>
                <Pencil />
              </Button>
              <Switch
                size="sm"
                checked={type.active}
                disabled={busy}
                aria-label={`${type.label} is offered`}
                onCheckedChange={(active) => toggle.mutate({ id: type.id, active })}
              />

              {/* The marks take their own line under the name, which keeps the name readable. */}
              <div className="flex basis-full flex-wrap items-center gap-2 sm:gap-3">
                {APPLICANT_KINDS.map((kind) => (
                  <span key={kind} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {APPLICANT_KIND_LABELS[kind]}
                    <SelectField
                      size="sm"
                      options={type.staff_only ? STAFF_MARK_OPTIONS : MARK_OPTIONS}
                      value={paperMark(type, kind)}
                      disabled={busy}
                      onChange={(mark) => change.mutate({ id: type.id, changes: paperMarks(type, kind, mark) })}
                      className="w-auto"
                      aria-label={`${type.label}: ${APPLICANT_KIND_LABELS[kind]}`}
                    />
                  </span>
                ))}
                {/* The reason is on the wrapper: a disabled picker shows no hover text of its own. */}
                <Tooltip content={isSuperAdmin ? undefined : GROUP_LOCK_WHY}>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Group
                    <SelectField
                      size="sm"
                      options={isSuperAdmin ? GROUP_OPTIONS : PURCHASING_GROUP_OPTIONS}
                      value={String(type.group_no)}
                      disabled={busy || (!isSuperAdmin && type.group_no === LOCKED_GROUP)}
                      onChange={(value) => toGroup.mutate({ id: type.id, value: Number(value) })}
                      className="w-auto"
                      aria-label={`${type.label}: group`}
                    />
                  </span>
                </Tooltip>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  Has expiry date
                  <Switch
                    size="sm"
                    checked={type.expires}
                    disabled={busy}
                    aria-label={`${type.label} has an expiry date`}
                    onCheckedChange={(expires) => change.mutate({ id: type.id, changes: { expires } })}
                  />
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <EditValueDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title="Rename paper"
        description="New applications show the new name. Submitted ones keep the old one."
        label="Name"
        initialValue={renaming?.label ?? ""}
        submitLabel="Rename"
        onSubmit={(value) => rename.mutateAsync({ id: renaming.id, value })}
      />
    </div>
  );
}
