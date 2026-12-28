import { formatPHP } from "../../../../constants/sor";
import { usePaging } from "../../../../hooks/usePaging";
import { TablePager } from "../../../ui/TablePager";
import { Tooltip } from "../../../ui/Tooltip";
import ChargeWords from "./ChargeWords";

/** What a release takes from people for cases decided after their SOR was paid (#1910). Nothing shows when it takes none. */
export default function NegligenceCharges({ release }) {
  const charges = release.charges ?? [];
  const paging = usePaging(charges);
  if (charges.length === 0) return null;

  return (
    <section aria-label="Taken for earlier SORs" className="space-y-2">
      <Tooltip
        content={`These Negligence Cases were decided after their SOR was paid, so the cut comes off the person's whole amount on this release, after every other cut. The company keeps it.${release.status === "draft" ? " It is fixed when the release is approved. Someone who is paid nothing here keeps theirs for a later release." : ""}`}
      >
        <h2 tabIndex={0} className="w-fit rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          Taken for earlier SORs ({charges.length})
        </h2>
      </Tooltip>
      <ul className="divide-y divide-border/60">
        {paging.rows.map((charge) => (
          <li key={`${charge.caseId}-${charge.employee.id}-${charge.paidOn.kind}-${charge.paidOn.year}`} aria-label={charge.employee.name} className="flex items-baseline justify-between gap-3 py-2">
            <ChargeWords charge={charge} name={charge.employee.name} />
            <p className="shrink-0 font-mono text-sm tabular-nums text-amber-11">−{formatPHP(charge.taken)}</p>
          </li>
        ))}
      </ul>
      <TablePager {...paging} noun="cuts" className="px-0" />
    </section>
  );
}
