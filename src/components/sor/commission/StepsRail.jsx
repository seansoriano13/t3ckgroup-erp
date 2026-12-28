import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPHP } from "../../../constants/sor";
import { formatPercent } from "./commissionView";

const cents = (pesos) => Math.round(pesos * 100);

function Step({ label, value, strong, hint }) {
  return (
    <div className="flex items-baseline justify-between gap-3 lg:block">
      <p className="text-xs font-semibold text-muted-foreground" title={hint}>{label}</p>
      <p aria-label={label} className={cn("whitespace-nowrap font-bold tabular-nums text-foreground", strong ? "text-lg font-extrabold" : "text-base")}>{value}</p>
    </div>
  );
}
const Sign = ({ children }) => <span aria-hidden className="hidden self-center text-lg font-light text-muted-foreground lg:block">{children}</span>;

/** From the contract value to the Commission Pool in one line, and proof that the parts add up to it. */
export default function StepsRail({ values, result }) {
  // What a department has no position for yet is a part too: the figure shows it as one.
  const parts = result.departments.flatMap((d) => [...d.parts.map((p) => p.amount), ...(d.unassigned > 0 ? [d.unassigned] : [])]);
  const shared = parts.reduce((sum, amount) => sum + cents(amount), 0);
  const left = cents(result.pool) - shared;
  return (
    <div className="grid gap-x-6 gap-y-1.5 border-t border-border bg-card/70 px-4 py-3 sm:grid-cols-2 sm:px-6 lg:flex lg:items-stretch lg:justify-between lg:gap-2">
      <Step label="Contract value, VAT included" value={formatPHP(result.contract)} />
      <Sign>−</Sign>
      <Step label={`Less VAT ${formatPercent(values.vatPercent)}`} hint="The contract value less its amount without VAT" value={formatPHP(result.vat)} />
      <Sign>−</Sign>
      <Step label={`Less withholding ${formatPercent(values.withholdingPercent)}`} hint="Of the amount without VAT" value={formatPHP(result.withholding)} />
      <Sign>=</Sign>
      <Step label="Commissionable Revenue" value={formatPHP(result.commissionable)} />
      <Sign>×</Sign>
      <Step label="Pool rate" value={formatPercent(values.poolPercent)} />
      <Sign>=</Sign>
      <Step label="Commission Pool" strong value={formatPHP(result.pool)} />
      {result.pool > 0 && (
        <p className="flex items-center gap-1.5 text-xs font-bold sm:col-span-2 sm:justify-end lg:border-l lg:border-border lg:pl-4">
          {left === 0 ? (
            <span className="flex items-center gap-1.5 whitespace-nowrap text-jade-11" title="Added together, the parts are the Commission Pool to the centavo.">
              <Check size={14} aria-hidden /> {parts.length} parts add up
            </span>
          ) : (
            <span className="text-amber-11">{formatPHP(left / 100)} is not shared: the departments do not add up to 100%.</span>
          )}
        </p>
      )}
    </div>
  );
}
