import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

/**
 * Every task in the period, once: one bar split by status, and under it one
 * count per status that opens the list. The bar and the counts are the same
 * numbers, so the bar's total is the "All tasks" figure and nothing is shown
 * twice. `segments` are `{ label, value, sub, className, tone, onClick }`;
 * `className` colours the bar piece and the dot. A zero is left out of the bar
 * but keeps its count, so the colours never change meaning.
 */
export default function TaskStatusBreakdown({ segments, caption, onAll }) {
  const total = segments.reduce((sum, s) => sum + (s.value || 0), 0);
  return (
    <figure className="grid min-w-0 gap-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm text-muted-foreground">
          <span className="font-semibold tabular-nums text-foreground">{total.toLocaleString()}</span>{" "}
          {total === 1 ? "task" : "tasks"}
          {caption ? ` · ${caption}` : ""}
        </span>
        {onAll && (
          <Button
            type="button"
            variant="ghost"
            onClick={onAll}
            className="group/all h-auto gap-1 border-0 p-0 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
          >
            See all tasks
            <ArrowUpRight aria-hidden className="size-3 opacity-60 group-hover/all:opacity-100" />
          </Button>
        )}
      </figcaption>
      <div
        role="img"
        aria-label={segments.map((s) => `${s.label}: ${s.value || 0}`).join(", ")}
        className="flex h-2.5 w-full gap-px overflow-hidden rounded-full bg-muted"
      >
        {total > 0 &&
          segments
            .filter((s) => s.value > 0)
            .map((s) => <div key={s.label} className={s.className} style={{ width: `${(s.value / total) * 100}%` }} />)}
      </div>
      <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-6">
        {segments.map((s) => (
          <Count key={s.label} {...s} />
        ))}
      </dl>
    </figure>
  );
}

function Count({ label, value, sub, className, tone, onClick }) {
  const isZero = !value;
  const valueTone = isZero ? "text-muted-foreground" : tone === "attention" ? "text-amber-11" : "text-foreground";
  const body = (
    <>
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground group-hover/count:text-foreground">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", className)} />
        <span className="min-w-0 truncate">{label}</span>
        {onClick && <ArrowUpRight aria-hidden className="size-3 shrink-0 opacity-40 group-hover/count:opacity-100" />}
      </dt>
      <dd className={cn("pl-3.5 text-xl font-semibold tabular-nums tracking-tight", valueTone)}>{(value || 0).toLocaleString()}</dd>
      {sub && <dd className="pl-3.5 text-xs text-muted-foreground">{sub}</dd>}
    </>
  );
  if (!onClick) return <div className="min-w-0">{body}</div>;
  return (
    <div className="min-w-0">
      <Button
        type="button"
        variant="ghost"
        onClick={onClick}
        className="group/count flex h-auto w-full flex-col items-start justify-start gap-0.5 whitespace-normal rounded-sm border-0 p-0 text-left font-normal hover:bg-transparent"
      >
        {body}
      </Button>
    </div>
  );
}
