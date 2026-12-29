import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import SectionHeader from "../ui/SectionHeader";

// The same colours as the strip under the lines.
const REASONS = {
  overdue: { words: "overdue, not submitted", dot: "bg-amber-a8" },
  awaiting: { words: "waiting on their Head", dot: "bg-violet-a7" },
};

const daysAgo = (days) => (days === 0 ? "Today" : days === 1 ? "1 day ago" : `${days} days ago`);
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * "What to chase": one line per team (or person) and reason, oldest first, with
 * a dot for each task. The words and the number carry the meaning; the colour
 * only repeats it. `lines` and `more` come from utils/whatToChase.
 */
export default function ChaseList({ lines, more, by, caption, onOpen }) {
  return (
    <div className="grid min-w-0 gap-1">
      <SectionHeader
        title="What to chase"
        rangeLabel={caption}
        description="Oldest first. Days are counted from the day each task was logged, Manila time."
      />
      {lines.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">Nothing to chase. No task is overdue or waiting on a Head.</p>
      ) : (
        <ul className="divide-y divide-border">
          {lines.map((line) => (
            <li key={line.key}>
              <Line line={line} onClick={() => onOpen(line)} />
            </li>
          ))}
        </ul>
      )}
      {more.tasks > 0 && (
        <p className="border-t border-border pt-2 text-xs text-muted-foreground">
          {more.tasks.toLocaleString()} more in{" "}
          {by === "person" ? plural(more.groups, "person", "people") : plural(more.groups, "team", "teams")}
        </p>
      )}
    </div>
  );
}

function Line({ line, onClick }) {
  const { words, dot } = REASONS[line.status];
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className="group/line grid h-auto w-full grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center justify-normal gap-x-3 gap-y-1 whitespace-normal rounded-sm border-0 px-1 py-2.5 text-left font-normal lg:grid-cols-[6rem_minmax(0,12rem)_14rem_minmax(0,1fr)_auto]"
    >
      <span className="text-sm font-semibold tabular-nums text-foreground">{daysAgo(line.days)}</span>
      <span className="min-w-0 truncate text-sm font-medium text-foreground">{line.name}</span>
      <ArrowUpRight
        aria-hidden
        className="size-3.5 text-muted-foreground opacity-40 group-hover/line:opacity-100 lg:order-last"
      />
      <span className="col-start-2 text-xs tabular-nums text-muted-foreground lg:col-start-auto lg:text-sm">
        {line.count.toLocaleString()} {words}
      </span>
      <span aria-hidden className="col-start-2 flex min-w-0 flex-wrap gap-1 lg:col-start-auto">
        {Array.from({ length: line.count }, (_, i) => (
          <span key={i} data-testid="chase-dot" className={cn("size-2 rounded-full", dot)} />
        ))}
      </span>
    </Button>
  );
}
