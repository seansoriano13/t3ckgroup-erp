import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Pencil, Plus, X } from "lucide-react";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { formatContractDate } from "./commissionView";
import { bandsFromRows, rowEnd, rowsFromBands } from "./kpiView";
import { Meter, UsageRow, UsageSection } from "./parts";
import { refreshCommission } from "./refreshCommission";

const DECIDED = "Both Commission Final Approvers agree on a percentage for each person";

/**
 * The rows, highest first. Only the first score of a row is typed: it ends just below the row above, so there is
 * never a gap or an overlap. The lowest row starts at 0 and takes no percentage.
 */
function EditForm({ bands, onDone }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState(() => rowsFromBands(bands));
  const { bands: next, problem } = bandsFromRows(rows);
  const set = (index, key, value) => setRows(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  const save = useMutation({
    mutationFn: () => kpiScoreService.setBands(next),
    onSuccess: () => {
      refreshCommission(queryClient, "kpiTable");
      toast.success("The KPI table is updated.");
      onDone();
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <form
      aria-label="KPI table"
      className="space-y-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (next) save.mutate();
      }}
    >
      <ul className="space-y-2">
        {rows.map((row, i) => (
          // Rows are only edited in place, added at the end or removed.
          <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              From
              <Input type="number" inputMode="numeric" min={1} max={100} step={1} aria-label={`Row ${i + 1}, first score`} value={row.from} onChange={(e) => set(i, "from", e.target.value)} containerClassName="w-20" className="h-8 text-right tabular-nums" />
              <span className="w-12 tabular-nums">to {rowEnd(rows, i)}</span>
            </span>
            <span className="flex items-center gap-2">
              pays
              <Input type="number" inputMode="decimal" min={0} max={100} step={0.01} aria-label={`Row ${i + 1}, percent paid`} value={row.keep} onChange={(e) => set(i, "keep", e.target.value)} containerClassName="w-24" className="h-8 text-right tabular-nums" />
              %
            </span>
            {rows.length > 1 && (
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.filter((_, at) => at !== i))}>
                <X />
              </Button>
            )}
          </li>
        ))}
        <li className="text-sm text-muted-foreground">From 0 to {rowEnd(rows, rows.length)}: both Commission Final Approvers agree on a percentage for each person.</li>
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => setRows([...rows, { from: "", keep: "" }])}>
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

function ChangeStart({ start, onClose }) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState(start);
  const change = useMutation({
    mutationFn: () => kpiScoreService.setCutStart(day),
    onSuccess: () => toast.success("The day cuts start is changed."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "kpiTable"),
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Change the day cuts start"
      description="A release has KPI cuts when its Commission Cycle starts on or after this day, and a Negligence Case lowers a share when it happened on or after it. An Approved release never changes, so a day that would change one is refused."
      confirmLabel="Change day"
      confirmDisabled={!day || day === start}
      onConfirm={() => change.mutate()}
    >
      <Input type="date" aria-label="Day cuts start" value={day} onChange={(e) => setDay(e.target.value)} />
    </ConfirmDialog>
  );
}

/** The policy's KPI table and the day cuts start (#1908). Everyone reads them, a Super Admin sets them. */
export default function KpiTableSection({ canEdit }) {
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const { data: bands, error } = useQuery({ queryKey: ["commissionKpiBands"], queryFn: () => kpiScoreService.getBands() });
  const { data: start } = useQuery({ queryKey: ["commissionCutStart"], queryFn: () => kpiScoreService.getCutStart() });

  return (
    <UsageSection
      title="KPI table"
      description="How much of each share a KPI Score pays. The company keeps the rest."
      action={canEdit && bands && !editing && (
        <Button type="button" variant="outline" size="sm" aria-label="Edit the KPI table" onClick={() => setEditing(true)}>
          <Pencil /> Edit
        </Button>
      )}
    >
      {editing ? (
        <EditForm bands={bands} onDone={() => setEditing(false)} />
      ) : error ? (
        <p className="px-4 py-3 text-sm text-amber-11">Couldn&apos;t load the KPI table.</p>
      ) : bands?.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          The KPI table is not typed yet. A release that needs it can&apos;t be approved. {canEdit ? "Type it with Edit." : "A Super Admin types it here."}
        </p>
      ) : (
        (bands ?? []).map((b) => (
          <UsageRow
            key={b.from}
            label={`${b.from} to ${b.to}`}
            sub={b.keep == null ? DECIDED : undefined}
            meter={b.keep == null ? null : <Meter value={b.keep} />}
            value={b.keep == null ? "Per person" : `${b.keep}%`}
          />
        ))
      )}
      {start && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Cuts start on {formatContractDate(start)}</p>
            <p className="text-xs text-muted-foreground">KPI cuts are for a Commission Cycle that starts on or after this day. A Negligence Case counts when it happened on or after it.</p>
          </div>
          {canEdit && <Button type="button" variant="outline" size="sm" onClick={() => setMoving(true)}>Change day</Button>}
        </div>
      )}
      {moving && <ChangeStart start={start} onClose={() => setMoving(false)} />}
    </UsageSection>
  );
}
