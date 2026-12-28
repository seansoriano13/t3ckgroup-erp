import StatusBadge from "../../StatusBadge";
import DetailGrid from "../../record/DetailGrid";
import { NEVER_RELEASED, RELEASE_STATUS, formatContractDate, formatPercent, missingLabel, releaseName, waitingReasons } from "./commissionView";
import { cycleName } from "./kpiView";
import { WARRANTY_HELP, warrantyBadge } from "./warrantyView";

const NOT_YET = <span className="text-muted-foreground">Not yet</span>;

/** The release an SOR is on, or will join: `expected` says which of the two, where no label beside it does. */
export function ReleaseName({ schedule, expected = false }) {
  if (!schedule) return "Never released";
  if (schedule.paidOutside) return "Paid outside a release";
  const status = schedule.onRelease && RELEASE_STATUS[schedule.release.status];
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {releaseName(schedule.release)}
      {expected && !schedule.onRelease && <span className="text-xs font-normal text-muted-foreground">expected</span>}
      {status && <StatusBadge theme={status.theme} label={status.label} />}
    </span>
  );
}

/** When an SOR was won, when the client finished paying, and the release it belongs to; `withCycle` adds the Commission Cycle, for the SOR window. */
export function ReleaseDatesList({ view, withCycle = false, className }) {
  const { schedule, contractDate, collectedOn } = view;
  const { cycleStart: start, cycleEnd: end } = schedule ?? {};
  const facts = [
    { label: "PO date", help: "The Contract Date: the day of the client's PO or contract.", value: contractDate ? formatContractDate(contractDate) : NOT_YET },
    { label: "Client paid", help: "The day the client finished paying, as Finance ticked it.", value: collectedOn ? formatContractDate(collectedOn) : NOT_YET },
  ];
  // With no Contract Date there is no cycle and no release to name.
  if (contractDate || !schedule || schedule.paidOutside) facts.push({ label: schedule?.release && !schedule.onRelease ? "Expected release" : "Release", value: <ReleaseName schedule={schedule} /> });
  if (withCycle && start) facts.push({ label: "Commission Cycle", help: `Contract Dates from ${formatContractDate(start)} to ${formatContractDate(end)}.`, value: cycleName({ start, end }) });
  const hold = view.conditions?.warrantyHold;
  if (hold) {
    facts.push({
      label: "Warranty Hold",
      help: `${WARRANTY_HELP} It is ${formatPercent(hold.percent)} of the contract.${hold.state === "partly_returned" ? ` ${formatPercent(hold.waitsPercent)} still waits for the client.` : ""}`,
      value: hold.state === "returned" || hold.schedule?.release ? <ReleaseName schedule={hold.schedule} expected /> : `${formatPercent(hold.percent)}, ${warrantyBadge(hold).label.toLowerCase()}`,
    });
  }
  return <DetailGrid items={facts} min="8.5rem" className={className} />;
}

/** What an SOR still waits for, in words, and who can fill in a missing Contract Date. */
export function StillMissing({ view }) {
  const { conditions, schedule, contractDateBy } = view;
  if (!conditions.eligible) return <p className="text-xs text-muted-foreground">{NEVER_RELEASED}</p>;
  if (schedule?.onRelease || schedule?.paidOutside) return null;
  const missing = conditions.missing.filter((key) => key !== "contract_date").map(missingLabel);
  const reasons = waitingReasons(schedule ?? {});
  return (
    <div className="space-y-1 text-xs">
      {contractDateBy && (
        <p className="rounded-lg bg-amber-3 px-3 py-2 text-amber-11">
          This SOR has no Contract Date yet, so it has no cycle and no release.{" "}
          {contractDateBy.canFill
            ? "Press Edit at the top and type the day of the client's PO."
            : `The Deal Team can type it in with Edit${contractDateBy.dealOwner ? `. Ask ${contractDateBy.dealOwner}` : ""}.`}
        </p>
      )}
      {missing.length > 0 && <p className="text-muted-foreground"><span className="font-semibold text-foreground">Still missing:</span> {missing.join(", ")}</p>}
      {reasons.map((reason) => <p key={reason} className="text-muted-foreground">{reason}</p>)}
    </div>
  );
}
