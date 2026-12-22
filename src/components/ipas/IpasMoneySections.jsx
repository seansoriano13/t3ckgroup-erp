import { CircleAlert, Check } from "lucide-react";

import { Button } from "../ui/button";
import SectionHeader from "../ui/SectionHeader";
import { SelectField } from "../ui/SelectField";
import StatusBadge from "../StatusBadge";
import { IpasSection } from "./IpasSections";
import IpasLandedCostTable from "./IpasLandedCostTable";
import { useEditable } from "@/components/record/sectionChrome";
import {
  IPAS_COMPUTATION_STATUS,
  IPAS_COMPUTATION_STATUSES,
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_LANDED_COST_REASON,
  IPAS_LANDED_COST_SPLITS,
  IPAS_LANDED_COST_SPLIT_LABELS,
  IPAS_LANDED_COST_STATUS,
  ipasSectionLabel,
} from "../../constants/ipas";
import { formatAmount } from "../../utils/ipas";
import { notAskedYetNames } from "../../utils/ipasPaymentQueue";
import { formatDay } from "../../utils/ipasPayments";
import { forexRate, LANDED_COST_MARK_LABEL, landedCostWhy } from "../../utils/landedCost";

const SPLIT_OPTIONS = IPAS_LANDED_COST_SPLITS.map((value) => ({
  value,
  label: IPAS_LANDED_COST_SPLIT_LABELS[value],
}));

const pesos = (value) => formatAmount(value, "PHP");

/** An amount inside a sentence or a label, in the same monospace figures as the tables. */
const Amt = ({ children }) => <span className="font-mono tabular-nums">{children}</span>;

/**
 * The mark Landed Cost carries wherever it is read: Draft, Final or not available (ADR 0059).
 */
export function LandedCostBadge({ status }) {
  const known = status in LANDED_COST_MARK_LABEL ? status : IPAS_LANDED_COST_STATUS.UNAVAILABLE;
  // Unavailable is registered as "not available" in status.js, so it is not read as the procurement outcome of that name.
  const registered = known === IPAS_LANDED_COST_STATUS.UNAVAILABLE ? "not_available" : known;
  return <StatusBadge status={registered} label={LANDED_COST_MARK_LABEL[known]} />;
}

/**
 * Section 3's costing: the computation status (Encoding, Encoded, LC GS Done,
 * LC Odoo Done) and Landed Cost per line and per unit with its Draft or
 * Final mark and how it was spread.
 *
 * The status jumps to any step, either way, by Purchasing (`canSetStatus(from, to)`
 * says; feedback on #595: the steps mean little until Purchasing says so). The current step looks selected for everyone and carries a tick like
 * the steps before it; LC Odoo Done, once reached, is green (#586). Section 3's
 * sign-offs arrive as `children`, below the Landed Cost.
 */
export function IpasCostingSection({ ipas, canChange: granted = false, canSetStatus, onSetStatus, onSetSplit, canSetMarkup = false, onSetMarkup, showStatus = false, children = null }) {
  const canChange = useEditable(granted);
  const canStep = useEditable(true) && Boolean(onSetStatus);
  const lc = ipas.landedCost;
  const currentIndex = IPAS_COMPUTATION_STATUSES.indexOf(ipas.computationStatus);
  const unavailable = lc.status === IPAS_LANDED_COST_STATUS.UNAVAILABLE;
  const foreign = lc.isForeign;
  const why = landedCostWhy(lc, notAskedYetNames(ipas));
  const forex = forexRate(ipas.payments ?? [], ipas.currency);
  const mayStep = (status, index) =>
    index !== currentIndex && (canSetStatus ? canSetStatus(ipas.computationStatus, status) : granted);
  const anyStep = IPAS_COMPUTATION_STATUSES.some((status, index) => mayStep(status, index));

  return (
    <IpasSection title={ipasSectionLabel("costing")}>
      <div className="space-y-4">
        {/* The four computation steps are kept for the edit view only; the record says Draft or Final. */}
        {showStatus && (
        <div>
          <SectionHeader title="Computation status" className="border-b-0 pb-2" />
          <ol className="mt-2 flex flex-wrap items-center gap-2" aria-label="Computation status">
            {IPAS_COMPUTATION_STATUSES.map((status, index) => {
              const done = index <= currentIndex;
              const current = index === currentIndex;
              const finished = current && status === IPAS_COMPUTATION_STATUS.LC_ODOO_DONE;
              return (
                <li key={status}>
                  {canStep && anyStep ? (
                    <Button
                      size="sm"
                      variant={current ? "secondary" : "outline"}
                      aria-pressed={current}
                      disabled={!current && !mayStep(status, index)}
                      className={`gap-1.5 ${
                        finished
                          ? "border-green-400 bg-green-2 font-semibold text-green-11"
                          : current
                            ? "border-foreground/40 font-semibold"
                            : ""
                      }`}
                      onClick={() => !current && onSetStatus(status)}
                    >
                      {done && <Check size={13} aria-hidden="true" />}
                      {IPAS_COMPUTATION_STATUS_LABELS[status]}
                    </Button>
                  ) : (
                    <span
                      className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[0.8rem] font-medium ${
                        finished
                          ? "border-green-400 bg-green-2 font-semibold text-green-11"
                          : current
                            ? "border-foreground/40 bg-secondary font-semibold text-foreground"
                            : done
                              ? "border-green-400 text-green-11"
                              : "border-border text-muted-foreground"
                      }`}
                      aria-current={current ? "step" : undefined}
                    >
                      {done && <Check size={13} aria-hidden="true" />}
                      {IPAS_COMPUTATION_STATUS_LABELS[status]}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
        )}

        <div className="space-y-3">
          <SectionHeader title="Landed Cost" className="border-b-0 pb-2">
            <LandedCostBadge status={lc.status} />
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Spread charges</span>
              {canChange ? (
                <SelectField
                  size="sm"
                  options={SPLIT_OPTIONS}
                  value={ipas.landedCostSplit}
                  onChange={onSetSplit}
                  className="w-auto"
                  aria-label="Spread charges"
                />
              ) : (
                <span className="font-medium text-foreground">
                  {IPAS_LANDED_COST_SPLIT_LABELS[ipas.landedCostSplit]}
                </span>
              )}
            </div>
          </SectionHeader>

          {unavailable ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm"
            >
              <CircleAlert size={16} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div>
                <p className="font-semibold text-foreground">Landed Cost is not available yet</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {lc.reason === IPAS_LANDED_COST_REASON.NO_PAYMENTS
                    ? `This Odoo PO is in ${lc.currency || "a foreign currency"}. Nothing is paid yet, and there is no ${lc.currency || "Reference"} Reference Rate on or before the day this IPAS was raised, so the Draft can't be worked out. Record a payment to get it.`
                    : lc.reason === IPAS_LANDED_COST_REASON.NO_REFERENCE_RATE
                      ? `A payment has no pesos taken from the bank yet, and there is no ${lc.currency || "Reference"} Reference Rate on or before its date to work out its pesos. Fill the pesos in to get Landed Cost.`
                      : lc.reason === IPAS_LANDED_COST_REASON.FREIGHT_CURRENCY
                        ? "The freight is in a currency that is neither pesos nor the PO's currency, so it can't be converted. Enter the freight in pesos or in the PO's currency."
                        : "The Odoo PO has no item lines to cost."}
                </p>
              </div>
            </div>
          ) : (
            <>
              {why && (
                <p
                  role="status"
                  data-testid="landed-cost-why"
                  className="flex items-start gap-2 rounded-lg border border-amber-a4 bg-amber-a2 p-3 text-xs text-amber-11"
                >
                  <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />
                  <span>{why}</span>
                </p>
              )}
              {foreign && forex && (
                <p className="text-xs text-muted-foreground" data-testid="ipas-forex-rate">
                  Forex rate{" "}
                  <span className="font-semibold text-foreground tabular-nums">{forex.text}</span>
                  {forex.estimate && ", a Draft until every payment has its pesos taken from the bank"}.
                </p>
              )}
              {foreign && lc.rate && lc.reasons?.noPaymentsYet && (
                <p className="text-xs text-muted-foreground" data-testid="ipas-reference-rate">
                  Converted at{" "}
                  <span className="font-semibold text-foreground tabular-nums">{lc.rate.rate.toFixed(4)}</span> PHP per {lc.currency}, the
                  Reference Rate of {formatDay(lc.rate.rateDate)}, until a payment is recorded.
                </p>
              )}
              {foreign && lc.rate && !lc.reasons?.noPaymentsYet && (
                <p className="text-xs text-muted-foreground">
                  Converted at{" "}
                  <span className="font-semibold text-foreground tabular-nums">{lc.rate.rate.toFixed(4)}</span> PHP per {lc.currency}:{" "}
                  <Amt>{pesos(lc.rate.phpDebited)}</Amt> {lc.estimate ? "(taken from the bank, plus the Reference Rate for the rest)" : "taken from the bank"} for{" "}
                  <Amt>{formatAmount(lc.rate.foreignPaid, lc.currency)}</Amt> across {lc.rate.payments}{" "}
                  {lc.rate.payments === 1 ? "payment" : "payments"}.
                </p>
              )}
              {lc.usedSplit !== lc.split && (
                <p className="text-xs text-amber-11">
                  Nothing on the lines has a price to spread by, so charges are spread equally.
                </p>
              )}
              <IpasLandedCostTable ipas={ipas} canSetMarkup={canSetMarkup} onSetMarkup={onSetMarkup} />
            </>
          )}
        </div>
      </div>
      {children}
    </IpasSection>
  );
}
