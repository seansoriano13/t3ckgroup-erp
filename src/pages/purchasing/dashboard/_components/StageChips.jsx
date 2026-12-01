import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/**
 * The stage totals as compact chips (label · number · "n SORs"), the same at
 * every width; the row wraps and never scrolls sideways. A stat with `onClick`
 * is a button. `end` (the Value open chip) is the last chip in the row.
 */
export default function StageChips({ stats, end }) {
  return (
    <ul className="flex flex-wrap items-center gap-2" aria-label="Stage totals">
      {stats.map((stat) => {
        const zero = stat.value === 0;
        const body = (
          <>
            <span className="text-muted-foreground">{stat.label}</span>
            <span
              className={cn(
                "font-semibold tabular-nums",
                zero ? "text-muted-foreground" : stat.tone === "attention" ? "text-amber-11" : "text-foreground",
              )}
            >
              {stat.value}
            </span>
            {stat.sub ? <span className="text-muted-foreground">{stat.sub}</span> : null}
          </>
        );
        return (
          <li key={stat.label} className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={stat.onClick}
              className="h-8 gap-1.5 whitespace-nowrap px-2.5 text-xs font-normal"
            >
              {body}
            </Button>
          </li>
        );
      })}
      {end ? <li className="max-w-full">{end}</li> : null}
    </ul>
  );
}
