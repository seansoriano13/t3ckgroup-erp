import { formatPHP } from "../../../../constants/sor";
import { formatPercent, releaseName } from "../commissionView";

/**
 * What a release takes for a case decided after its SOR was paid (#1910): the SOR, where it was paid, the rate and
 * the reason. `name` is whose it is, on a list of several people; `mine` on the viewer's own card.
 */
export default function ChargeWords({ charge, name, mine = false }) {
  const { sorNo, paidOn, percent, reason, dropped } = charge;
  return (
    <div className="min-w-0">
      {name && <p className="text-sm font-medium text-foreground">{name}</p>}
      <p className={name ? "text-xs text-muted-foreground" : "text-sm font-medium text-foreground"}>Negligence Case on {sorNo}</p>
      <p className="text-xs break-words text-amber-11">
        {formatPercent(percent)} off what {mine ? "you were" : "they were"} paid for it on the {releaseName(paidOn)} release. {reason}
      </p>
      {dropped > 0 && <p className="text-xs text-muted-foreground">There was not enough on this release. The other {formatPHP(dropped)} is dropped, not carried over.</p>}
    </div>
  );
}
