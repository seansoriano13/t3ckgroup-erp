import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/**
 * The stage totals as compact chips (label · number · "n SORs"), the same from tablet
 * width; the row wraps and never scrolls sideways. On a phone they sit in two even columns,
 * so the wrap does not leave a ragged stack of chips of every width. A stat with `onClick`
 * is a button. `end` (the Value open chip) is the last chip in the row.
 */
export default function StageChips({ stats, end }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center" aria-label="Stage totals">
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
          <li key={stat.label} className="min-w-0 sm:shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={stat.onClick}
              // h-full on a phone: both chips in a row are as tall as the one whose words wrap.
              className="h-full min-h-8 w-full flex-wrap justify-start gap-x-1.5 gap-y-0 px-2.5 py-1 text-left text-xs font-normal whitespace-normal sm:h-8 sm:w-auto sm:flex-nowrap sm:py-0 sm:whitespace-nowrap"
            >
              {body}
            </Button>
          </li>
        );
      })}
      {end ? <li className="col-span-2 max-w-full">{end}</li> : null}
    </ul>
  );
}
