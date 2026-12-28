import { Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPHP } from "../../../constants/sor";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";

/** The computed people know no row of their own: blank rows are skipped, so match them up in order. */
const placed = (part, people) => {
  let next = 0;
  return part.names.flatMap((name, at) => (name.trim() ? [{ ...people[next++], at }] : []));
};

/** The names on one part, typed in place. Several share it evenly, each with their own amount. `roomy` is for one part on its own, not a list of them. */
export default function PartNames({ part, people: computed, onChange, roomy = false }) {
  if (part.fund) return <p className="text-xs text-muted-foreground" title="A fund the department keeps. It is never paid to one person.">Kept as a fund</p>;
  const people = placed(part, computed);
  const rows = part.names.length ? part.names : [""];
  const set = (index, value) => onChange(rows.map((n, i) => (i === index ? value : n)));
  return (
    <div className={cn(roomy ? "max-w-sm space-y-1.5" : "space-y-0.5 max-sm:space-y-1")}>
      {rows.map((name, i) => (
        // The rows are only ever edited in place, added at the end or removed.
        <div key={i} className="flex items-center gap-1">
          <Input
            aria-label={rows.length > 1 ? `${part.label}, name ${i + 1}` : `${part.label}, name`}
            placeholder="No name yet"
            list="commission-people"
            value={name}
            onChange={(e) => set(i, e.target.value)}
            className={cn("font-medium max-sm:text-base", !roomy && "h-[22px] rounded-md border-border/70 bg-transparent px-1.5 py-0 text-xs max-sm:h-9 max-sm:rounded-lg max-sm:px-2.5")}
          />
          {rows.length > 1 && (
            <>
              <span className="shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                {name.trim() ? formatPHP(people.find((p) => p.at === i)?.amount) : ""}
              </span>
              <Button type="button" variant="ghost" size="icon-sm" className="size-6 max-sm:size-9" aria-label={`Remove name ${i + 1} from ${part.label}`} onClick={() => onChange(rows.filter((_, at) => at !== i))}>
                <X />
              </Button>
            </>
          )}
          {rows.length === 1 && !roomy && (
            <Button type="button" variant="ghost" size="icon-sm" className="size-6 max-sm:size-9" title="Add another name" aria-label={`Add another name to ${part.label}`} disabled={!name.trim()} onClick={() => onChange([...rows, ""])}>
              <Plus />
            </Button>
          )}
        </div>
      ))}
      {(rows.length > 1 || roomy) && (
        <Button type="button" variant="ghost" size="sm" className={cn(!roomy && "h-6 px-1.5 text-[11px]")} disabled={!rows.at(-1).trim()} onClick={() => onChange([...rows, ""])}>
          <Plus /> Add another name
        </Button>
      )}
    </div>
  );
}
