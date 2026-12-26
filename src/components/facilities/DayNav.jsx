import { addDays, format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { manilaDate, parseManilaDate } from "@/lib/manilaDate";

/** Which day the page shows: previous, next, Today and a date picker. No day after today. */
export default function DayNav({ date, today, onChange }) {
  const day = parseManilaDate(date);
  const move = (step) => onChange(manilaDate(addDays(day, step)));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1">
        <Button variant="outline" size="icon" className="size-10" aria-label="Previous day" onClick={() => move(-1)}>
          <ChevronLeft />
        </Button>
        <p className="min-w-36 text-center text-sm font-semibold text-foreground">
          {date === today ? "Today, " : ""}
          {format(day, date === today ? "MMM d" : "EEE, MMM d, yyyy")}
        </p>
        <Button variant="outline" size="icon" className="size-10" aria-label="Next day" disabled={date >= today} onClick={() => move(1)}>
          <ChevronRight />
        </Button>
      </div>
      <Button variant="outline" className="h-10" disabled={date === today} onClick={() => onChange(today)}>
        Today
      </Button>
      <Input
        type="date"
        aria-label="Go to date"
        value={date}
        max={today}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        containerClassName="w-40"
        className="h-10"
      />
    </div>
  );
}
