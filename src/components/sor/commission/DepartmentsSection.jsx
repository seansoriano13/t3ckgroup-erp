import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { commissionService } from "../../../services/commissionService";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { isPercentInRange } from "../../../utils/commission";
import { holderDays, holderState } from "../../../utils/commissionHolders";
import { manilaToday } from "../../../lib/manilaDate";
import StatusBadge from "../../StatusBadge";
import { SelectField } from "../../ui/SelectField";
import { compactPHP, isFundPosition } from "./commissionView";
import { refreshCommission } from "./refreshCommission";
import { Meter, Swatch, UsageRow, UsageSection } from "./parts";
import HoldersEditor from "./HoldersEditor";
import ChangeHistory from "./ChangeHistory";

const INPUT_CLASS = "text-right tabular-nums";

const sumOf = (values) => values.reduce((sum, v) => sum + (Number(v) || 0), 0);
const isHundred = (total) => Math.abs(total - 100) <= 0.01;

function Total({ total, className = "" }) {
  return (
    <span className={`text-xs tabular-nums ${isHundred(total) ? "text-muted-foreground" : "font-semibold text-destructive"} ${className}`}>
      Total {total.toFixed(2)}%{!isHundred(total) && " — must be 100%"}
    </span>
  );
}

const HOLDER_STATES = {
  current: { order: 0 },
  upcoming: { order: 1, theme: "blue", label: "Upcoming", title: "Does not hold it yet" },
  past: { order: 2, theme: "mauve", label: "Past", title: "No longer holds it. Still paid for sales won on those days." },
};

/** Who holds the Position now, then who will, then who did. The days show only where there are some. */
function HolderList({ holders }) {
  const today = manilaToday();
  const rows = holders
    .map((h) => ({ ...h, state: holderState(h, today), days: holderDays(h) }))
    .sort((a, b) => HOLDER_STATES[a.state].order - HOLDER_STATES[b.state].order || (b.startsOn ?? "").localeCompare(a.startsOn ?? ""));

  return (
    <ul className="min-w-0 flex-1 space-y-0.5" title="Holders split the Position's share evenly unless percentages are typed">
      {!rows.some((h) => h.state === "current") && <li>{rows.length === 0 ? "No holder: unattributed" : "No holder now: unattributed"}</li>}
      {rows.map((h) => {
        const badge = HOLDER_STATES[h.state];
        return (
          <li key={`${h.employeeId}-${h.startsOn ?? ""}`} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className={h.state === "current" ? "text-foreground" : ""}>{`${h.name}${h.removed ? " (removed)" : ""}${h.percent == null ? "" : ` ${h.percent}%`}`}</span>
            {h.days && <span className="tabular-nums">{h.days}</span>}
            {badge.label && <StatusBadge theme={badge.theme} label={badge.label} title={badge.title} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The Position Holders of one Commission Position, company-wide, each with the
 * days they hold it (#1900). A Super Admin changes them here. The Department Reserve Fund is a fund and takes none.
 */
function PositionHolders({ position, holders, canEdit }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: (next) => commissionService.setPositionHolders(position.id, next),
    onSuccess: () => {
      refreshCommission(queryClient, "holders");
      toast.success(`${position.name} holders updated.`);
      setEditing(false);
    },
    onError: (err) => toast.error(err.message),
  });

  if (isFundPosition(position.name)) {
    return <p className="text-xs text-muted-foreground">Fund, never paid to a person</p>;
  }
  if (editing) {
    return <HoldersEditor positionName={position.name} saved={holders} withDays saving={save.isPending} onSave={(next) => save.mutate(next)} onCancel={() => setEditing(false)} />;
  }

  return (
    <div className="flex items-start justify-between gap-3 text-xs text-muted-foreground">
      <HolderList holders={holders} />
      {canEdit && (
        <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${position.name} holders`} onClick={() => setEditing(true)}>
          Holders
        </Button>
      )}
    </div>
  );
}

const MANAGER_HINT = "Whoever holds this position is the department's head: they see each person's commission in it.";

/** Picks the department's manager position (#1903). Saved on choosing, and logged by the database. */
function ManagerPosition({ department, positions }) {
  const queryClient = useQueryClient();
  const current = positions.find((p) => p.isManager)?.id ?? "none";
  const save = useMutation({
    mutationFn: (id) => commissionService.setManagerPosition(department.id, id === "none" ? null : id),
    onSuccess: () => toast.success(`${department.name} manager position updated.`),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "positions"),
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
      <span className="text-muted-foreground" title={MANAGER_HINT}>Manager position</span>
      <SelectField
        aria-label={`${department.name} manager position`}
        size="sm"
        className="w-56 max-w-full"
        disabled={save.isPending}
        value={current}
        onChange={(id) => id !== current && save.mutate(id)}
        options={[{ value: "none", label: "None" }, ...positions.filter((p) => !isFundPosition(p.name)).map((p) => ({ value: p.id, label: p.name }))]}
      />
    </div>
  );
}

/**
 * The positions inside one Commission Department, as name · percent. Read-only
 * by default; a Super Admin gets an Edit button that turns them into inputs.
 */
function PositionsDetail({ department, canEdit, actorId }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(null);

  const { data: positions = [], isLoading } = useQuery({
    queryKey: ["commissionPositions", department.id],
    queryFn: () => commissionService.getPositions(department.id),
  });

  const { data: holders } = useQuery({
    queryKey: ["commissionHolders", "company"],
    queryFn: () => commissionService.getPositionHolders(),
    enabled: !department.isSales,
  });

  const rows = draft ?? positions;
  const total = sumOf(rows.map((r) => r.allocationPercent));
  const dirty = draft !== null;
  const valid = isHundred(total) && rows.length > 0 && rows.every((r) => isPercentInRange(r.allocationPercent)) && rows.every((r) => r.name.trim());
  const patch = (index, change) => setDraft(rows.map((row, i) => (i === index ? { ...row, ...change } : row)));

  const save = useMutation({
    mutationFn: () => commissionService.savePositionAllocations(department.id, rows.map((r) => ({ ...r, name: r.name.trim(), allocationPercent: Number(r.allocationPercent) || 0 })), actorId),
    onSuccess: () => {
      refreshCommission(queryClient, "positions");
      toast.success(`${department.name} positions updated.`);
      setDraft(null);
    },
    onError: (err) => toast.error(err.message),
  });

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading positions…</p>;

  if (!dirty) {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
          {positions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No positions — the whole allocation stays with the department.</p>
          ) : (
            <div className="grid flex-1 gap-x-8 gap-y-2 sm:grid-cols-2">
              {positions.map((p) => (
                <div key={p.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted-foreground">
                      {p.name}
                      {p.isManager && <StatusBadge theme="blue" label="Manager" title={MANAGER_HINT} />}
                    </span>
                    <span className="font-medium tabular-nums text-foreground">{p.allocationPercent}%</span>
                  </div>
                  {!department.isSales && holders && (
                    <PositionHolders position={p} holders={holders.filter((h) => h.positionId === p.id)} canEdit={canEdit} />
                  )}
                </div>
              ))}
            </div>
          )}
          {canEdit && (
            <Button type="button" variant="outline" size="sm" aria-label={`Edit ${department.name} positions`} onClick={() => setDraft(positions)}>
              <Pencil /> Edit
            </Button>
          )}
        </div>
        {department.isSales ? (
          <p className="text-xs text-muted-foreground">The head of Sales is the Sales Director named on each SOR.</p>
        ) : (
          canEdit && positions.length > 0 && <ManagerPosition department={department} positions={positions} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <div key={row.id ?? `new-${i}`} className="flex items-center gap-2">
          <Input aria-label={`Position ${i + 1} name`} value={row.name} onChange={(e) => patch(i, { name: e.target.value })} placeholder="Position name" containerClassName="flex-1"  />
          <Input aria-label={`Position ${i + 1} percent`} type="number" step="0.001" min={0} max={100} value={row.allocationPercent} onChange={(e) => patch(i, { allocationPercent: e.target.value })} containerClassName="w-20" className={INPUT_CLASS} />
          <span className="text-xs text-muted-foreground">%</span>
          <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove position ${i + 1}`} onClick={() => setDraft(rows.filter((_, j) => j !== i))}>
            <Trash2 />
          </Button>
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft([...rows, { name: "", allocationPercent: 0 }])}>
          <Plus /> Add position
        </Button>
        <div className="flex items-center gap-3">
          <Total total={total} />
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
          <Button type="button" size="sm" disabled={!valid || save.isPending} onClick={() => save.mutate()}>Save positions</Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Each Commission Department's fixed share of the pool. A department opens onto
 * its positions. A Super Admin edits the allocations here — in place, not on a
 * separate admin page — and the set must always add to 100.
 */
export default function DepartmentsSection({ departments, canViewAllFinancials, canEdit, actorId }) {
  const queryClient = useQueryClient();
  const [openName, setOpenName] = useState(null);
  const [draft, setDraft] = useState(null);

  // The dashboard's totals carry no ids; the editors need them.
  const { data: records = [] } = useQuery({
    queryKey: ["commissionDepartments"],
    queryFn: () => commissionService.getDepartments(),
  });
  const idOf = (name) => records.find((r) => r.name === name)?.id;

  const editing = draft !== null;
  const values = (record) => draft?.[record.id] ?? record.allocationPercent;
  const total = sumOf(records.map(values));
  const dirty = editing && records.some((r) => Number(values(r)) !== r.allocationPercent);

  const save = useMutation({
    mutationFn: () => commissionService.saveDepartmentAllocations(records.map((r) => ({ ...r, allocationPercent: Number(values(r)) || 0 })), actorId),
    onSuccess: () => {
      refreshCommission(queryClient, "departments");
      toast.success("Department allocations updated.");
      setDraft(null);
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <UsageSection
      title="Departments"
      description="Fixed split of the pool across Commission Departments. Open one to see its positions."
      action={canEdit && !editing && records.length > 0 && (
        <Button type="button" variant="outline" size="sm" onClick={() => setDraft({})}>
          <Pencil /> Edit allocations
        </Button>
      )}
    >
      {editing
        ? records.map((r) => {
            const shown = departments.find((d) => d.name === r.name);
            return (
              <UsageRow
                key={r.id}
                lead={<Swatch color={shown?.color} />}
                label={r.name}
                meter={<Meter value={Number(values(r)) || 0} color={shown?.color} />}
                value={
                  <span className="flex items-center justify-end gap-1">
                    <Input aria-label={`${r.name} allocation percent`} type="number" step="0.001" min={0} max={100} value={values(r)} onChange={(e) => setDraft({ ...draft, [r.id]: e.target.value })} containerClassName="w-20" className={INPUT_CLASS} />
                    <span className="text-xs font-normal text-muted-foreground">%</span>
                  </span>
                }
              />
            );
          })
        : departments.length === 0
          ? // With no departments the box was an empty hairline: say so in it.
            <p className="px-4 py-3 text-sm text-muted-foreground">No Commission Departments yet.</p>
          : departments.map((d) => {
            const id = idOf(d.name);
            return (
              <UsageRow
                key={d.name}
                lead={<Swatch color={d.color} />}
                label={d.name}
                sub={d.isSales ? "Paid out by role on each SOR" : "Company reserve"}
                meter={<Meter value={d.allocationPercent} color={d.color} />}
                value={`${d.allocationPercent}%`}
                valueSub={d.amount != null ? compactPHP(d.amount) : "Restricted"}
                open={openName === d.name}
                onToggle={() => setOpenName((n) => (n === d.name ? null : d.name))}
                detail={id ? <PositionsDetail department={{ id, name: d.name, isSales: d.isSales }} canEdit={canEdit} actorId={actorId} /> : undefined}
              />
            );
          })}
      {editing && (
        <div className="flex items-center justify-end gap-3 px-4 py-3">
          <Total total={total} />
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
          <Button type="button" size="sm" disabled={!dirty || !isHundred(total) || !records.every((r) => isPercentInRange(values(r))) || save.isPending} onClick={() => save.mutate()}>Save allocations</Button>
        </div>
      )}
      {canViewAllFinancials && (
        <div className="px-4 py-3 empty:hidden">
          <ChangeHistory />
        </div>
      )}
    </UsageSection>
  );
}
