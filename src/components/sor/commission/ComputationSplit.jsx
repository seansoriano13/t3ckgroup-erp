import { Plus, X } from "lucide-react";
import { formatPHP } from "../../../constants/sor";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { formatPercent } from "./commissionView";
import { SplitBar, Swatch } from "./parts";

/** The names on one part. Several share it evenly, each with their own amount. */
function Names({ part, people, onChange }) {
  const rows = part.names.length ? part.names : [""];
  const set = (index, value) => onChange(rows.map((n, i) => (i === index ? value : n)));
  return (
    <div className="space-y-1">
      {rows.map((name, i) => (
        // The rows are only ever edited in place, added at the end or removed.
        <div key={i} className="flex items-center gap-1">
          <Input
            aria-label={rows.length > 1 ? `${part.label}, name ${i + 1}` : `${part.label}, name`}
            placeholder="No name yet"
            list="commission-people"
            value={name}
            onChange={(e) => set(i, e.target.value)}
            className="h-8 rounded-lg px-2 text-sm"
          />
          {rows.length > 1 && (
            <>
              <span className="w-24 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {name.trim() ? formatPHP(people.find((p) => p.at === i)?.amount) : ""}
              </span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove name ${i + 1} from ${part.label}`} onClick={() => onChange(rows.filter((_, at) => at !== i))}>
                <X />
              </Button>
            </>
          )}
          {rows.length === 1 && (
            <Button type="button" variant="ghost" size="icon-sm" title="Add another name" aria-label={`Add another name to ${part.label}`} disabled={!name.trim()} onClick={() => onChange([...rows, ""])}>
              <Plus />
            </Button>
          )}
        </div>
      ))}
      {rows.length > 1 && (
        <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => onChange([...rows, ""])}>
          <Plus /> Add another name
        </Button>
      )}
    </div>
  );
}

/** The computed people know no row of their own: blank rows are skipped, so match them up in order. */
const placed = (part, people) => {
  let next = 0;
  return part.names.flatMap((name, at) => (name.trim() ? [{ ...people[next++], at }] : []));
};

/**
 * The whole pool, department by department, down to each name. `departments` is what was typed,
 * `result` the same worked out in pesos.
 */
export default function ComputationSplit({ departments, result, colors, onNames }) {
  return (
    // Columns, not a grid: a short card (Sales) must not leave a hole beside a tall one.
    <div className="gap-4 lg:columns-2">
      {departments.map((d, i) => {
        const share = result.departments[i];
        return (
          <section key={d.key ?? d.name} aria-label={d.name} className="mb-4 min-w-0 break-inside-avoid rounded-xl border border-border bg-card p-4">
            <div className="flex items-baseline justify-between gap-3">
              <h4 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
                <Swatch color={colors[d.key]} />
                <span className="truncate">{d.name}</span>
                <span className="font-normal text-muted-foreground">{formatPercent(d.percent)}</span>
              </h4>
              <span className="shrink-0 text-base font-semibold tabular-nums text-foreground">{formatPHP(share.amount)}</span>
            </div>
            <SplitBar className="mt-2" parts={d.parts.map((p, at) => ({ key: p.key ?? p.label, percent: p.percent, color: `color-mix(in oklab, ${colors[d.key]} ${Math.max(35, 100 - at * 14)}%, var(--card))` }))} />
            <ul className="mt-3 divide-y divide-border/60">
              {d.parts.map((p, at) => (
                <li key={p.key ?? p.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-2 sm:grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)_5.5rem]">
                  <span className="pt-1.5 text-sm text-foreground">
                    {p.label} <span className="whitespace-nowrap text-xs text-muted-foreground">{formatPercent(p.percent)}</span>
                  </span>
                  <div className="order-last col-span-2 min-w-0 sm:order-none sm:col-span-1">
                    {p.fund ? (
                      <p className="pt-1.5 text-xs text-muted-foreground">Fund, never paid to a person</p>
                    ) : (
                      <Names part={p} people={placed(p, share.parts[at].people)} onChange={(names) => onNames(i, at, names)} />
                    )}
                  </div>
                  <span className="pt-1.5 text-right text-sm font-medium tabular-nums text-foreground">{formatPHP(share.parts[at].amount)}</span>
                </li>
              ))}
              {share.unassigned > 0 && (
                <li className="flex items-center justify-between gap-3 py-2 text-sm text-muted-foreground">
                  <span>No position set yet</span>
                  <span className="tabular-nums">{formatPHP(share.unassigned)}</span>
                </li>
              )}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
