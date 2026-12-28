import { formatPHP } from "../../../constants/sor";
import { Tooltip } from "../../ui/Tooltip";
import { Meter } from "./parts";
import { deductionLine } from "./salesTargetView";
import { useSalesTarget } from "./useSalesTarget";

const COUNTS =
  "Every project with a PO date in these 12 months counts with its contract value. Retail, lost, deleted and practice ones do not. The result is rounded down to a whole percent.";

/**
 * How far the company is from its yearly sales target (#1911), in one line per target year: a percentage for people
 * with a Sales share, and the amounts too for the full view. Nobody else gets anything, and it shows nothing then.
 */
export default function SalesTarget() {
  const { data } = useSalesTarget();
  if (!data?.years.length) return null;
  return (
    <section aria-label="Sales target" className="mb-4 space-y-1.5">
      {data.years.map((y) => (
        <Tooltip key={y.yearStart} side="bottom" align="start" className="max-w-sm" content={<><p>{deductionLine(y)}</p><p className="mt-1">{COUNTS}</p></>}>
          <div tabIndex={0} className="flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-sm text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <span className="text-muted-foreground"><span className="font-medium text-foreground">Sales target</span> {y.year}</span>
            {y.result == null ? (
              <span className="text-muted-foreground">Not typed yet</span>
            ) : (
              <>
                <span className="font-medium tabular-nums text-foreground">{y.result}%</span>
                <span className="w-16 sm:w-32"><Meter value={y.result} /></span>
              </>
            )}
            {data.fullView && y.target != null && <span className="tabular-nums text-muted-foreground">{formatPHP(y.sold)} of {formatPHP(y.target)}</span>}
          </div>
        </Tooltip>
      ))}
    </section>
  );
}
