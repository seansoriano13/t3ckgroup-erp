import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Pencil, Plus, X } from "lucide-react";
import { salesTargetService } from "../../../services/salesTargetService";
import { formatPHP } from "../../../constants/sor";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { Meter, UsageRow, UsageSection } from "./parts";
import { refreshCommission } from "./refreshCommission";
import { bandsFromRows, rowEnd, rowsFromBands } from "./salesTargetView";
import { useSalesTarget } from "./useSalesTarget";

function TypeTarget({ row, onClose }) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(row.target == null ? "" : String(row.target));
  const save = useMutation({
    mutationFn: () => salesTargetService.setTarget(row.yearStart, Number(amount)),
    onSuccess: () => toast.success("The sales target is saved."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "salesTarget"),
  });
  const ready = Number(amount) > 0 && Number(amount) !== row.target;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Sales target ${row.year}`}
      description="The contract value the company has to sell in these 12 months. It can change until that year's May release is approved."
      confirmLabel="Save target"
      confirmDisabled={!ready}
      onConfirm={() => save.mutate()}
    >
      <Input type="number" inputMode="decimal" min={0} step={0.01} aria-label="Target amount" value={amount} onChange={(e) => setAmount(e.target.value)} className="tabular-nums" />
      <p className="mt-1.5 h-4 text-xs tabular-nums text-muted-foreground">{Number(amount) > 0 && formatPHP(Number(amount))}</p>
    </ConfirmDialog>
  );
}

/** The target of each year. The database gives the amounts to the full view only, so for anyone else there is nothing here. */
function Targets({ targets, canEdit }) {
  const [typing, setTyping] = useState(null);
  return (
    <UsageSection title="Sales target" description="What the company has to sell from 1 April to 31 March. Only people who see every amount see these.">
      {targets.map((t) => (
        <div key={t.yearStart} className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{t.year}</p>
            <p className="text-xs text-muted-foreground">
              {t.open ? `For the May ${Number(t.yearStart.slice(0, 4)) + 1} release` : `Used by the May ${Number(t.yearStart.slice(0, 4)) + 1} release, so it can't change`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className={t.target == null ? "text-sm text-muted-foreground" : "text-sm font-medium tabular-nums text-foreground"}>{t.target == null ? "Not typed" : formatPHP(t.target)}</span>
            {canEdit && t.open && (
              <Button type="button" variant="outline" size="icon-sm" aria-label={`Type the sales target ${t.year}`} onClick={() => setTyping(t)}>
                <Pencil />
              </Button>
            )}
          </div>
        </div>
      ))}
      {typing && <TypeTarget row={typing} onClose={() => setTyping(null)} />}
    </UsageSection>
  );
}

/**
 * The rows, highest first. Only the first percent of a row is typed: it ends just below the row above, and the last
 * row starts at 0, so there is never a gap or an overlap.
 */
function EditBands({ bands, onDone }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState(() => rowsFromBands(bands));
  const { bands: next, problem } = bandsFromRows(rows);
  const set = (index, key, value) => setRows(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  const last = rows.length - 1;
  const save = useMutation({
    mutationFn: () => salesTargetService.setBands(next),
    onSuccess: () => {
      refreshCommission(queryClient, "salesTarget");
      toast.success("The deduction table is updated.");
      onDone();
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <form
      aria-label="Sales target deduction table"
      className="space-y-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (next) save.mutate();
      }}
    >
      <ul className="space-y-2">
        <li className="text-sm text-muted-foreground">100% and above: nothing is taken off.</li>
        {rows.map((row, i) => (
          // Rows are only edited in place, added above the last one or removed.
          <li key={i === last ? "last" : i} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              From
              {i === last ? (
                <span className="w-20 px-3 text-right tabular-nums">0</span>
              ) : (
                <Input type="number" inputMode="numeric" min={1} max={99} step={1} aria-label={`Row ${i + 1}, first percent`} value={row.from} onChange={(e) => set(i, "from", e.target.value)} containerClassName="w-20" className="h-8 text-right tabular-nums" />
              )}
              <span className="w-14 tabular-nums">to {rowEnd(rows, i) === "" ? "" : `${rowEnd(rows, i)}%`}</span>
            </span>
            <span className="flex items-center gap-2">
              takes off
              <Input type="number" inputMode="decimal" min={0} max={100} step={0.01} aria-label={`Row ${i + 1}, percent taken off`} value={row.take} onChange={(e) => set(i, "take", e.target.value)} containerClassName="w-24" className="h-8 text-right tabular-nums" />
              %
            </span>
            {i < last && (
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.filter((_, at) => at !== i))}>
                <X />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => setRows([...rows.slice(0, last), { from: "", take: "" }, rows[last]])}>
        <Plus /> Add row
      </Button>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {problem && <span className="min-w-0 text-xs text-muted-foreground">{problem}</span>}
        <span className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
          <Button type="submit" size="sm" disabled={!next || save.isPending}>Save</Button>
        </span>
      </div>
    </form>
  );
}

/** The yearly sales target and what a miss takes off (#1911). Everyone reads the table, a Super Admin sets both. */
export default function SalesTargetSection({ canEdit }) {
  const [editing, setEditing] = useState(false);
  const { data: result } = useSalesTarget();
  const { data: bands, error } = useQuery({ queryKey: ["commissionSalesTargetBands"], queryFn: () => salesTargetService.getBands() });

  return (
    <>
      {result?.targets?.length > 0 && <Targets targets={result.targets} canEdit={canEdit} />}
      <UsageSection
        title="Sales target deduction"
        description="What is taken off every Sales share on the May release when the company sold less than its target from 1 April to 31 March. The result is rounded down first, so 99.9% is 99%."
        action={canEdit && bands && !editing && (
          <Button type="button" variant="outline" size="sm" aria-label="Edit the deduction table" onClick={() => setEditing(true)}>
            <Pencil /> Edit
          </Button>
        )}
      >
        {editing ? (
          <EditBands bands={bands} onDone={() => setEditing(false)} />
        ) : error ? (
          <p className="px-4 py-3 text-sm text-amber-11">Couldn&apos;t load the deduction table.</p>
        ) : bands?.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            The deduction table is not typed yet. A May release that needs it can&apos;t be approved. {canEdit ? "Type it with Edit." : "A Super Admin types it here."}
          </p>
        ) : bands ? (
          <>
            <UsageRow label="100% and above" meter={<Meter value={0} />} value="Nothing off" />
            {bands.map((b) => (
              <UsageRow key={b.from} label={b.from === b.to ? `${b.from}%` : `${b.from}% to ${b.to}%`} meter={<Meter value={b.take} />} value={`${b.take}% off`} />
            ))}
          </>
        ) : null}
      </UsageSection>
    </>
  );
}
