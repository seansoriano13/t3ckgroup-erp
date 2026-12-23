import StatusBadge from "../../StatusBadge";
import { Tooltip } from "../../ui/Tooltip";
import { NEVER_RELEASED, RELEASE_STATUS, formatContractDate, missingLabel, releaseName, waitingReasons } from "./commissionView";

function Fact({ label, help, children }) {
  const name = <dt className="w-fit text-xs text-muted-foreground">{label}</dt>;
  return (
    <div className="min-w-0">
      {help ? <Tooltip content={help}>{name}</Tooltip> : name}
      <dd className="text-sm font-semibold text-foreground">{children}</dd>
    </div>
  );
}

const NOT_YET = <span className="font-medium text-muted-foreground">Not yet</span>;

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

/** When an SOR was won, when the client finished paying, and the cycle and release it belongs to. `children` are more facts beside them. */
export function ReleaseDatesList({ view, className, children }) {
  const { schedule } = view;
  return (
    <dl className={className}>
      <Fact label="PO date" help="The Contract Date: the day of the client's PO or contract.">{view.contractDate ? formatContractDate(view.contractDate) : NOT_YET}</Fact>
      <Fact label="Client paid" help="The day the client finished paying, as Finance ticked it.">{view.collectedOn ? formatContractDate(view.collectedOn) : NOT_YET}</Fact>
      {/* With no Contract Date there is no cycle and no release to name. */}
      {(view.contractDate || !schedule || schedule.paidOutside) && (
        <Fact label={schedule?.release && !schedule.onRelease ? "Expected release" : "Release"}><ReleaseName schedule={schedule} /></Fact>
      )}
      {children}
    </dl>
  );
}

const monthOf = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-PH", { month: "short", year: "numeric" });

/** The Commission Cycle, for the SOR window. */
export function CycleFact({ schedule }) {
  if (!schedule?.cycleStart) return null;
  return (
    <Fact label="Commission Cycle" help={`Contract Dates from ${formatContractDate(schedule.cycleStart)} to ${formatContractDate(schedule.cycleEnd)}.`}>
      {/* A cycle is always whole months. */}
      {`${monthOf(schedule.cycleStart)} to ${monthOf(schedule.cycleEnd)}`}
    </Fact>
  );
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
