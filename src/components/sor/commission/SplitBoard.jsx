import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { formatPercent } from "./commissionView";
import { Swatch } from "./parts";
import { figureOf } from "./poolSplit";
import { splitStart } from "./zoom/splitZoom";
import { useZoom } from "./zoom/useZoom";
import ZoomFigure from "./zoom/ZoomFigure";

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
 * The left-to-right figure of a whole split (poolSplit.js), with every department and its parts listed under
 * it, since the figure opens one department at a time. `partBody(part, department)` adds what a screen needs
 * under a part (its names); typing there follows that part in the figure. `children` is the strip along the bottom.
 */
export default function SplitBoard({ split, model, partBody, children }) {
  const start = useMemo(() => splitStart(model), [model]);
  const zoom = useZoom(model, start);
  const pieces = model.departments.flatMap((d) => d.pieces);
  const followed = pieces.find((p) => p.id === zoom.id)?.part.id;
  const follow = (part) => {
    const piece = part.id !== followed && pieces.find((p) => p.part.id === part.id);
    if (piece) zoom.follow(piece.id);
  };
  if (!start) return <p className="text-sm text-muted-foreground">No Commission Department has a share yet.</p>;
  return (
    <section className="@container overflow-hidden rounded-2xl border border-border bg-card">
      <div className="space-y-6 p-4 sm:p-5">
        <ZoomFigure model={model} zoom={zoom} />
        <div className="gap-x-7 border-t border-border/60 pt-4 @xl:columns-2 @4xl:columns-3">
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
                  <PartRow key={part.id} part={part} followed={part.id === followed} onFocus={() => follow(part)}>
                    {partBody?.(part, d)}
                  </PartRow>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
      {children}
    </section>
  );
}
