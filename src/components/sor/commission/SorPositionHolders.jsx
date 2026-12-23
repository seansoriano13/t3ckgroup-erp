import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { isPercentInRange } from "../../../utils/commission";
import { holdsOn } from "../../../utils/commissionHolders";
import { formatPHP } from "../../../constants/sor";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { formatPercent } from "./commissionView";
import { EstimatedAmount } from "./parts";
import { refreshCommission } from "./refreshCommission";
import HoldersEditor from "./HoldersEditor";
import ChangeHistory from "./ChangeHistory";

/** Refetches everything a change to holders or an SOR's own set can move. */
function useSave(mutationFn, done) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      refreshCommission(queryClient, "holders");
      done?.();
    },
    onError: (err) => toast.error(err.message),
  });
}

/** The SOR's own Department Allocation: all the Commission Departments, adding up to 100. */
function AllocationEditor({ opportunityId, breakdown, onClose }) {
  const { data: departments = [] } = useQuery({
    queryKey: ["commissionDepartments"],
    queryFn: () => commissionService.getDepartments(),
  });
  const [draft, setDraft] = useState({});
  const inForce = (d) => breakdown.departmentShares.find((s) => s.name === d.name)?.allocationPercent ?? d.allocationPercent;
  const value = (d) => draft[d.id] ?? inForce(d);
  const total = departments.reduce((sum, d) => sum + (Number(value(d)) || 0), 0);
  const valid = departments.length > 0 && Math.abs(total - 100) <= 0.01 && departments.every((d) => isPercentInRange(value(d)));
  const save = useSave((allocations) => commissionService.setSorDepartments(opportunityId, allocations), onClose);

  return (
    <div className="space-y-2 rounded-xl border border-border p-3">
      {departments.map((d) => (
        <div key={d.id} className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{d.name}</span>
          <span className="flex items-center gap-1">
            <Input
              type="number"
              step="0.001"
              min={0}
              max={100}
              aria-label={`${d.name} percent on this SOR`}
              value={value(d)}
              onChange={(e) => setDraft({ ...draft, [d.id]: e.target.value })}
              containerClassName="w-20"
              className="text-right tabular-nums"
            />
            <span className="text-xs text-muted-foreground">%</span>
          </span>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className={`text-xs tabular-nums ${valid ? "text-muted-foreground" : "font-semibold text-destructive"}`}>
          Total {total.toFixed(2)}%{!valid && ": must be 100%"}
        </span>
        {breakdown.usesOwnDepartments && (
          <Button type="button" variant="outline" size="sm" disabled={save.isPending} onClick={() => save.mutate([])}>
            Use company allocation
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button
          type="button"
          size="sm"
          disabled={!valid || save.isPending}
          onClick={() => save.mutate(departments.map((d) => ({ departmentId: d.id, percent: Number(value(d)) })))}
        >
          Save for this SOR
        </Button>
      </div>
    </div>
  );
}

/** One Position on this SOR: its holders and what is left unattributed. */
function Position({ position, opportunityId, canOverride, asOf, viewerId }) {
  const [editing, setEditing] = useState(false);
  const { data: rows } = useQuery({
    queryKey: ["commissionHolders", opportunityId],
    queryFn: () => commissionService.getPositionHolders(opportunityId),
    enabled: editing,
  });
  const { data: company } = useQuery({
    queryKey: ["commissionHolders", "company"],
    queryFn: () => commissionService.getPositionHolders(),
    enabled: editing,
  });
  const save = useSave((holders) => commissionService.setPositionHolders(position.id, holders, opportunityId), () => setEditing(false));
  // Editing starts from the SOR's own holders, or else the company's of its Contract Date.
  const saved = (position.ownSet ? rows : company)?.filter((h) => h.positionId === position.id && !h.removed && holdsOn(h, asOf));

  return (
    <li className="space-y-1.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 text-foreground">
          {position.name}
          <span className="text-xs text-muted-foreground">{formatPercent(position.allocationPercent)}</span>
          {position.ownSet && <StatusBadge theme="amber" label="This SOR" title="This SOR names its own holders for this Position" />}
        </span>
        <span className="flex items-center gap-2">
          {position.amount != null && <span className="text-xs tabular-nums text-muted-foreground">{formatPHP(position.amount)}</span>}
          {canOverride && !position.isFund && !editing && (
            <Button type="button" variant="ghost" size="sm" aria-label={`Change ${position.name} holders on this SOR`} onClick={() => setEditing(true)}>
              Change
            </Button>
          )}
          {canOverride && position.ownSet && !editing && (
            <Button type="button" variant="ghost" size="sm" aria-label={`Use company holders for ${position.name}`} disabled={save.isPending} onClick={() => save.mutate([])}>
              Use company holders
            </Button>
          )}
        </span>
      </div>
      {position.isFund ? (
        <p className="text-xs text-muted-foreground">Fund, never paid to a person</p>
      ) : (
        <>
          {position.holders.map((h) => (
            <div key={h.employee.id} className="flex items-center justify-between gap-3 text-xs">
              <span className="text-muted-foreground">
                {h.employee.name} · {formatPercent(h.percent)}
              </span>
              {h.amount != null && <EstimatedAmount mine={h.employee.id === viewerId} className="font-semibold">{formatPHP(h.amount)}</EstimatedAmount>}
            </div>
          ))}
          {position.unattributedPercent > 0 && (
            <p className="text-xs text-amber-11">Unattributed: {formatPercent(position.unattributedPercent)}</p>
          )}
        </>
      )}
      {editing &&
        (saved ? (
          <HoldersEditor positionName={position.name} saved={saved} saving={save.isPending} onSave={(h) => save.mutate(h)} onCancel={() => setEditing(false)} />
        ) : (
          <p className="text-xs text-muted-foreground">Loading holders…</p>
        ))}
    </li>
  );
}

/**
 * The Commission Positions on one SOR, by Department, and whether the SOR uses
 * its own set. A Super Admin or a Commission Management list member
 * (`canOverride`) sets that here.
 */
export default function SorPositionHolders({ opportunityId, breakdown, viewerId }) {
  const [editingAllocation, setEditingAllocation] = useState(false);
  const departments = (breakdown.departmentShares || []).filter((d) => !d.isSales);
  const { canOverride, usesOwnDepartments, usesOwnHolders } = breakdown;

  return (
    <div className="space-y-3 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs font-bold text-muted-foreground">Position holders</p>
          {usesOwnDepartments && <StatusBadge theme="amber" label="Own allocation" title="This SOR uses its own Department Allocation" />}
          {usesOwnHolders && <StatusBadge theme="amber" label="Own holders" title="This SOR names its own holders for some Positions" />}
        </div>
        {canOverride && !editingAllocation && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            title="Only a Super Admin or the Commission Management list can change this"
            onClick={() => setEditingAllocation(true)}
          >
            Change allocation for this SOR
          </Button>
        )}
      </div>

      {editingAllocation && <AllocationEditor opportunityId={opportunityId} breakdown={breakdown} onClose={() => setEditingAllocation(false)} />}

      {departments.map((d) => (
        <section key={d.name}>
          <p className="text-xs font-semibold text-foreground">
            {d.name} · {formatPercent(d.allocationPercent)} of the pool
          </p>
          {d.positions?.length ? (
            <ul className="divide-y divide-border/60">
              {d.positions.map((p) => (
                <Position key={p.id} position={p} opportunityId={opportunityId} canOverride={canOverride} asOf={breakdown.rateAsOfDate} viewerId={viewerId} />
              ))}
            </ul>
          ) : (
            <p className="py-1 text-xs text-muted-foreground">No positions.</p>
          )}
        </section>
      ))}

      {breakdown.fullView && <ChangeHistory opportunityId={opportunityId} />}
    </div>
  );
}
