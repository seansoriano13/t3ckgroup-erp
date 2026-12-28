import { cn } from "@/lib/utils";
import { formatPercent } from "./commissionView";
import { Swatch } from "./parts";
import { figureOf } from "./poolSplit";

function PartRow({ part, followed, onFocus, children }) {
  return (
    <li onFocus={onFocus} className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-1.5 py-1 transition-colors", followed && "bg-muted")}>
      <span className={cn("text-[13px] font-semibold leading-tight", part.rest ? "text-muted-foreground" : "text-foreground")}>{part.label}</span>
      <span className="text-right text-[13px] font-bold tabular-nums text-foreground">{figureOf(part)}</span>
      <div className="col-start-1 min-w-0">{children}</div>
      {part.amount != null && (
        <span className="self-start pt-0.5 text-right text-[11px] tabular-nums text-muted-foreground" title={`${formatPercent(part.percentOfPool)} of the pool`}>
          {formatPercent(part.percentOfPool)}
        </span>
      )}
    </li>
  );
}

/**
 * Every department of a split with its parts, in columns where its container is wide enough.
 * `partBody(part, department)` adds what a screen needs under a part (its names), and `onFollow(part)`
 * runs when someone types there. `followed` is the id of the part to mark.
 */
export default function SplitLists({ split, followed, onFollow, partBody, className }) {
  return (
    <div className={cn("gap-x-7 @xl:columns-2 @4xl:columns-3", className)}>
      {split.departments.map((d) => (
        <section key={d.key} aria-label={d.name} className="mb-4 min-w-0 break-inside-avoid">
          <h4 className="flex items-baseline gap-2 border-b border-border px-1.5 pb-1.5 pt-1">
            <Swatch className="h-2.5 w-2.5 rounded-[3px]" color={d.color} />
            <span className="truncate text-sm font-extrabold text-foreground" title={d.name}>{d.name}</span>
            <span className="text-xs font-semibold text-muted-foreground">{formatPercent(d.percent)}</span>
            {d.amount != null && <span className="ml-auto text-base font-extrabold tabular-nums text-foreground">{figureOf(d)}</span>}
          </h4>
          <ul className="mt-0.5">
            {d.parts.map((part) => (
              <PartRow key={part.id} part={part} followed={part.id === followed} onFocus={() => onFollow?.(part)}>
                {partBody?.(part, d)}
              </PartRow>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
