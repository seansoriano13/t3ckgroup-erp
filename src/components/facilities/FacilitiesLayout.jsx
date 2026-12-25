import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

const PANEL = "rounded-xl border border-border bg-card p-4";

/**
 * Where the list, the details and the map (#1816) sit on a wide screen. With no
 * `map`, the details are a panel at the right of the list. With one, the map
 * takes the left and the list and details share the right, one at a time.
 * Narrower screens show the map then the list; the details open in a window.
 */
export default function FacilitiesLayout({ wide, map, list, details, onBack }) {
  if (!wide) {
    return (
      <div className="space-y-4">
        {map}
        {list}
      </div>
    );
  }
  const panel = details && (
    <div className={PANEL}>
      <Button type="button" variant="ghost" size="sm" className="-ml-2 mb-2" onClick={onBack}>
        <ArrowLeft /> All areas
      </Button>
      {details}
    </div>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_22.5rem] items-start gap-4">
      <div className="min-w-0">{map ?? list}</div>
      <aside aria-label={details ? "Area details" : "Areas"} className="min-w-0">
        {panel || (map ? list : <p className={`${PANEL} text-sm text-muted-foreground`}>No area chosen.</p>)}
      </aside>
    </div>
  );
}
