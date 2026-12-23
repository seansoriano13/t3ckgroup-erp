import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Pencil } from "lucide-react";
import { commissionService } from "../../../services/commissionService";
import { isPercentInRange } from "../../../utils/commission";
import { useSalesDirectorAccess } from "../../../hooks/useSalesDirectorAccess";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { SPLIT_PROJECT_TYPES, TONE, shareRoleLabel, splitRows } from "./commissionView";
import { useCommissionSplits } from "./useCommissionDashboard";
import { SplitBar, Swatch, UsageRow, UsageSection } from "./parts";
import TryFormula from "./TryFormula";
import RatesSection from "./RatesSection";
import DepartmentsSection from "./DepartmentsSection";
import GradePointsSection from "./GradePointsSection";
import KpiTableSection from "./KpiTableSection";
import NegligenceRatesSection from "./negligence/NegligenceRatesSection";
import SalesTargetSection from "./SalesTargetSection";

/**
 * The expanded body of a Split rule. Read-only by default; a Sales Director or
 * Super Admin gets an Edit button that turns the roles into inputs.
 */
function SplitDetail({ projectType, splits, canEdit, actorId }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null);
  const roles = projectType.roles;
  const saved = Object.fromEntries(roles.map((role) => [role, Number(splits.find((s) => s.shareRole === role)?.percent) || 0]));
  const values = draft ?? saved;
  const total = roles.reduce((sum, role) => sum + (Number(values[role]) || 0), 0);
  const allInRange = roles.every((role) => isPercentInRange(values[role] || 0));
  const dirty = draft !== null && roles.some((role) => Number(draft[role]) !== saved[role]);

  const stopEditing = () => {
    setDraft(null);
    setEditing(false);
  };

  const save = useMutation({
    mutationFn: () => commissionService.saveSplitsForProjectType(projectType.value, roles.map((role) => ({ shareRole: role, percent: Number(values[role]) || 0 })), actorId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["commissionSplits", projectType.value] });
      queryClient.invalidateQueries({ queryKey: ["commissionDashboard"] });
      queryClient.invalidateQueries({ queryKey: ["commissionSorView"] });
      toast.success(`${projectType.long} split updated.`);
      stopEditing();
    },
    onError: (err) => toast.error(err.message),
  });

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <div className="grid flex-1 gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
          {splitRows(splits, projectType.value).map((r) => (
            <div key={r.role} className="flex items-center justify-between gap-3 text-sm">
              <span className="flex items-center gap-2 text-muted-foreground"><Swatch tone={r.role} />{r.label}</span>
              <span className="font-medium tabular-nums text-foreground">{r.percent}%</span>
            </div>
          ))}
        </div>
        {canEdit && (
          <Button type="button" variant="outline" size="sm" aria-label={`Edit ${projectType.long} split`} onClick={() => setEditing(true)}>
            <Pencil /> Edit
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
        {roles.map((role) => (
          <div key={role} className="flex items-center justify-between gap-3 text-sm">
            <span className="flex items-center gap-2 text-muted-foreground"><Swatch tone={role} />{shareRoleLabel(role)}</span>
            <span className="flex items-center gap-1">
              <Input
                type="number"
                step="0.001"
                min={0}
                max={100}
                aria-label={`${shareRoleLabel(role)} percent`}
                value={values[role]}
                onChange={(e) => setDraft({ ...values, [role]: e.target.value })}
                containerClassName="w-20"
                className="h-7 rounded-md border border-border bg-card px-2 text-right text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-mauve-6"
              />
              <span className="text-xs text-muted-foreground">%</span>
            </span>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-end gap-3">
        <span className={`text-xs tabular-nums ${Math.abs(total - 100) > 0.01 ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
          Total {total.toFixed(2)}%{Math.abs(total - 100) > 0.01 && " — must be 100%"}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={stopEditing}>Cancel</Button>
        <Button type="button" size="sm" disabled={!dirty || !allInRange || save.isPending || Math.abs(total - 100) > 0.01} onClick={() => save.mutate()}>
          Save split
        </Button>
      </div>
    </div>
  );
}

/**
 * The rules behind the pool, as label · meter · number rows, and the only place
 * they are edited: the dated Commission Rates and Department Allocations (with
 * their positions) by a Super Admin, the Commission Split per Project Type by a
 * Sales Director or Super Admin. Everyone else reads, and can try the rules on any
 * contract value; the full view does that on the Computation tab.
 */
export default function FormulaTab({ access, departments }) {
  const { rates, rateHistory, salesPercent, canViewAllFinancials } = access;
  const { splits } = useCommissionSplits();
  const { user, isSuperAdmin, hasAccess: canEditSplits } = useSalesDirectorAccess();
  const [open, setOpen] = useState({});

  return (
    // Config rules (DESIGN.md): one centred column, max 56rem, with the 24px section rhythm.
    <div className="mx-auto max-w-[56rem] space-y-6">
      <div className="grid gap-6">
        <RatesSection rates={rates} rateHistory={rateHistory} salesPercent={salesPercent} canEdit={isSuperAdmin} actorId={user?.id} />
        <DepartmentsSection
          departments={departments}
          canViewAllFinancials={canViewAllFinancials}
          canEdit={isSuperAdmin}
          actorId={user?.id}
        />
      </div>

      <UsageSection
        title="Split rules"
        description={canEditSplits ? "How the Sales fund is divided on a SOR, by Project Type. Open one to see each role, and edit it." : "How the Sales fund is divided on a SOR, by Project Type. Open one to see each role."}
      >
        {SPLIT_PROJECT_TYPES.map((p) => {
          const rows = splitRows(splits[p.value], p.value);
          return (
            <UsageRow
              key={p.value}
              label={p.long}
              sub={p.blurb}
              open={!!open[p.value]}
              onToggle={() => setOpen((o) => ({ ...o, [p.value]: !o[p.value] }))}
              meter={<SplitBar parts={rows.map((r) => ({ key: r.role, percent: r.percent, color: TONE[r.role].solid }))} />}
              value={`${rows.length} role${rows.length === 1 ? "" : "s"}`}
              detail={<SplitDetail projectType={p} splits={splits[p.value]} canEdit={canEditSplits} actorId={user?.id} />}
            />
          );
        })}
      </UsageSection>

      <GradePointsSection canEdit={isSuperAdmin} />
      <KpiTableSection canEdit={isSuperAdmin} />
      <NegligenceRatesSection canEdit={isSuperAdmin} />
      <SalesTargetSection canEdit={isSuperAdmin} />

      {!canViewAllFinancials && <TryFormula access={access} splits={splits} />}
    </div>
  );
}
