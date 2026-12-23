import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Plus, X } from "lucide-react";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { bandsFromRows, rowEnd, rowsFromBands, withNewRow } from "./bandRows";
import { refreshCommission } from "./refreshCommission";

const NUMBER = "h-8 text-right tabular-nums";

/**
 * Types a policy table (#1908, #1911): only the first number of a row and its percentage (bandRows). `table` holds
 * what differs between the two, `save` sends the rows, `change` is what refreshCommission is told.
 */
export default function BandsEditor({ table, title, bands, save: send, change, saved, onDone }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState(() => rowsFromBands(bands, table));
  const { bands: next, problem } = bandsFromRows(rows, table);
  const { words, unit = "", lowestTyped } = table;
  const last = rows.length - 1;
  const canRemove = last > (lowestTyped ? 0 : 1);
  const set = (index, values) => setRows(rows.map((row, i) => (i === index ? { ...row, ...values } : row)));
  const save = useMutation({
    mutationFn: () => send(next),
    onSuccess: () => {
      refreshCommission(queryClient, change);
      toast.success(saved);
      onDone();
    },
    onError: (err) => toast.error(err.message),
  });
  const upTo = (i) => {
    const end = rowEnd(rows, i, table);
    return end === "" ? "" : `${end}${unit}`;
  };

  return (
    <form
      aria-label={title}
      className="space-y-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (next) save.mutate();
      }}
    >
      <ul className="space-y-2 text-sm text-muted-foreground">
        {words.above && <li>{words.above}</li>}
        {rows.map((row, i) =>
          i === last && !lowestTyped ? (
            <li key="last">From 0 to {upTo(i)}: {words.lowest}</li>
          ) : (
            // Rows are only edited in place, added above the last one or removed.
            <li key={i === last ? "last" : i} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-2">
                From
                {i === last ? (
                  <span className="w-20 px-3 text-right tabular-nums">0</span>
                ) : (
                  <Input type="number" inputMode="numeric" min={1} max={table.top} step={1} aria-label={`Row ${i + 1}, ${words.from}`} value={row.from} onChange={(e) => set(i, { from: e.target.value })} containerClassName="w-20" className={NUMBER} />
                )}
                <span className="w-14 tabular-nums">to {upTo(i)}</span>
              </span>
              <span className="flex items-center gap-2">
                {words.verb}
                <Input type="number" inputMode="decimal" min={0} max={100} step={0.01} aria-label={`Row ${i + 1}, ${words.value}`} value={row.value} onChange={(e) => set(i, { value: e.target.value })} containerClassName="w-24" className={NUMBER} />
                %
              </span>
              {i < last && canRemove && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.filter((_, at) => at !== i))}>
                  <X />
                </Button>
              )}
            </li>
          ),
        )}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => setRows(withNewRow(rows))}>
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
