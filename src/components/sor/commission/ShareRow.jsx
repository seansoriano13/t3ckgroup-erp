import { useId, useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { TableCell, TableRow } from "@/components/ui/table";
import { useAuth } from "../../../context/AuthContext";
import { formatPHP } from "../../../constants/sor";
import { Button } from "../../ui/button";
import Spinner from "../../ui/Spinner";
import { cutName, formatContractDate, partLabel } from "./commissionView";
import { ReleaseDatesList } from "./ReleaseFacts";
import { openSorWindow } from "./openSorWindow";
import { useSorCommission } from "./useSorCommission";
import CommissionZoom from "./zoom/CommissionZoom";

/** How this SOR's amount came about, read only when its row is opened. */
function HowItCameAbout({ opportunityId, employeeId }) {
  const { user } = useAuth();
  const { data: view, error } = useSorCommission(opportunityId);
  if (error) return <p className="text-sm text-muted-foreground">Couldn&apos;t load this. Close it and open it again.</p>;
  if (!view) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner size="xs" /> Working it out…</div>;
  return (
    <CommissionZoom view={view} viewerId={user?.id} employeeId={employeeId}>
      <ReleaseDatesList view={view} className="flex flex-wrap gap-x-7 gap-y-2" />
    </CommissionZoom>
  );
}

/**
 * One SOR in the Commission Shares of My commission. It opens into the zoom that shows where the
 * amount comes from; its arrow opens the SOR window (#1905), as the won projects do.
 */
export default function ShareRow({ row, employeeId }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <>
      <TableRow>
        <TableCell>
          <div className="flex min-w-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              aria-expanded={open}
              aria-controls={open ? panel : undefined}
              title="How this amount came about"
              onClick={() => setOpen(!open)}
              className="-ml-2.5 h-auto min-w-0 justify-start gap-2 py-1 text-left whitespace-normal"
            >
              <ChevronDown className={cn("text-muted-foreground transition-transform duration-200", !open && "-rotate-90")} />
              <span className="min-w-0">
                <span className="block font-medium text-foreground">{row.clientName}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  <span className="font-mono font-semibold text-foreground">{row.sorCode}</span>
                  {row.projectTitle ? ` · ${row.projectTitle}` : ""}
                </span>
              </span>
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => openSorWindow(row.id)} title="Open the SOR" aria-label={`Open ${row.sorCode}`} className="shrink-0 text-muted-foreground">
              <ArrowUpRight />
            </Button>
          </div>
        </TableCell>
        <TableCell className="text-xs text-muted-foreground">{row.parts.map(partLabel).join(", ")}</TableCell>
        <TableCell className="text-right tabular-nums text-muted-foreground">{row.contractDate ? formatContractDate(row.contractDate) : "—"}</TableCell>
        <TableCell className="text-right font-medium tabular-nums text-foreground">
          {formatPHP(row.amount)}
          {row.cut && (
            <span className="block text-xs font-normal text-amber-11" title={row.cut.cuts.map((cut) => `${cutName(cut)}: less ${formatPHP(cut.amount)}`).join("\n")}>
              {formatPHP(row.cut.paid)} after cuts
            </span>
          )}
        </TableCell>
      </TableRow>
      {open && (
        <TableRow id={panel}>
          <TableCell colSpan={4} className="whitespace-normal">
            <HowItCameAbout opportunityId={row.id} employeeId={employeeId} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
