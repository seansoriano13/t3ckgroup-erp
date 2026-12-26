import { ArrowUpRight, ClipboardCheck } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";

/** The link from a day's cleaning task to that day on the Facilities page (#1855). */
export default function FacilityDayLink({ date, onClose }) {
  if (!date) return null;
  return (
    <Button
      asChild
      variant="ghost"
      className="h-auto w-full justify-between gap-2 rounded-xl border border-border/50 bg-muted px-4 py-3 text-left text-sm font-bold text-foreground shadow-sm hover:bg-muted/70"
    >
      <Link to={`/facilities?date=${date}`} onClick={() => onClose?.()}>
        <span className="flex items-center gap-2">
          <ClipboardCheck size={14} />
          See the day in Facilities
        </span>
        <ArrowUpRight size={14} className="text-muted-foreground" />
      </Link>
    </Button>
  );
}
