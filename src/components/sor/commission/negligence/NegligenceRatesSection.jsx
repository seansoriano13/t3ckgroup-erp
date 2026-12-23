import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../../services/commissionService";
import { negligenceService } from "../../../../services/negligenceService";
import { isPercentInRange } from "../../../../utils/commission";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import QueryError from "../../../ui/QueryError";
import { UsageRow, UsageSection } from "../parts";
import { refreshCommission } from "../refreshCommission";
import { LEVELS } from "./negligenceView";

/** One department's four rates. A blank one is not typed: a release that needs it can't be approved. */
function EditForm({ department, saved, onDone }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => Object.fromEntries(LEVELS.map((l) => [l.value, saved[l.value] ?? ""])));
  const ready = LEVELS.every((l) => draft[l.value] === "" || isPercentInRange(draft[l.value]));
  const save = useMutation({
    mutationFn: () => negligenceService.setRates(department.id, LEVELS.map((l) => ({ level: l.value, percent: draft[l.value] === "" ? null : Number(draft[l.value]) }))),
    onSuccess: () => {
      refreshCommission(queryClient, "negligenceRates");
      toast.success(`The negligence rates of ${department.name} are updated.`);
      onDone();
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <form
      aria-label={`Negligence rates of ${department.name}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
        {LEVELS.map((l) => (
          <div key={l.value} className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{l.label}</span>
            <span className="flex items-center gap-2 text-muted-foreground">
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                min={0}
                max={100}
                aria-label={`${department.name}, ${l.label}, percent off`}
                value={draft[l.value]}
                onChange={(e) => setDraft({ ...draft, [l.value]: e.target.value })}
                containerClassName="w-24"
                className="h-8 text-right tabular-nums"
              />
              %
            </span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-xs text-muted-foreground">Each from 0 to 100</span>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!ready || save.isPending}>Save</Button>
      </div>
    </form>
  );
}

/** What a decided Negligence Case takes off a share, per department and level (#1910). Everyone reads it, a Super Admin sets it. */
export default function NegligenceRatesSection({ canEdit }) {
  const [openId, setOpenId] = useState(null);
  const { data: departments = [] } = useQuery({ queryKey: ["commissionDepartments"], queryFn: () => commissionService.getDepartments() });
  const { data: rates, error, refetch } = useQuery({ queryKey: ["commissionNegligenceRates"], queryFn: () => negligenceService.getRates() });

  return (
    <UsageSection
      title="Negligence rates"
      description={`What a decided Negligence Case takes off a share on that SOR. The company keeps it.${canEdit ? " Open a department to type its rates." : ""}`}
    >
      {error ? (
        <QueryError title="Couldn't load the negligence rates" onRetry={refetch} className="m-3" />
      ) : (
        rates && departments.map((d) => {
          const saved = rates[d.id] ?? {};
          const typed = LEVELS.filter((l) => saved[l.value] != null);
          const open = openId === d.id;
          return (
            <UsageRow
              key={d.id}
              label={d.name}
              sub={typed.length === 0 ? "Not typed yet. A release that needs one can't be approved." : typed.map((l) => `${l.label} ${saved[l.value]}%`).join(" · ")}
              value={`${typed.length} of ${LEVELS.length}`}
              valueSub="typed"
              open={open}
              onToggle={() => setOpenId(open ? null : d.id)}
              detail={canEdit && <EditForm department={d} saved={saved} onDone={() => setOpenId(null)} />}
            />
          );
        })
      )}
    </UsageSection>
  );
}
