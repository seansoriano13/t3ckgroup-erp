import { useId, useMemo, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPHP } from "../../../constants/sor";
import Reveal from "../../record/Reveal";
import { Button } from "../../ui/button";
import { formatPercent } from "./commissionView";
import SplitLists from "./SplitLists";
import { splitStart } from "./zoom/splitZoom";
import { useZoom } from "./zoom/useZoom";
import ZoomFigure from "./zoom/ZoomFigure";

const cents = (pesos) => Math.round(pesos * 100);

function Step({ label, hint, value }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground" title={hint}>{label}</dt>
      <dd aria-label={label} className="mt-0.5 text-sm font-bold tabular-nums whitespace-nowrap text-foreground">{value}</dd>
    </div>
  );
}

/** Proof that the parts add up to the Commission Pool, or what is left over. */
function AddsUp({ result }) {
  // What a department has no position for yet is a part too: the figure shows it as one.
  const parts = result.departments.flatMap((d) => [...d.parts.map((p) => p.amount), ...(d.unassigned > 0 ? [d.unassigned] : [])]);
  const left = cents(result.pool) - parts.reduce((sum, amount) => sum + cents(amount), 0);
  if (left !== 0) return <p className="text-xs font-bold text-amber-12">{formatPHP(left / 100)} is not shared: the departments do not add up to 100%.</p>;
  return (
    <p className="flex items-center gap-1.5 text-xs font-bold text-jade-11" title="Added together, the parts are the Commission Pool to the centavo.">
      <Check size={14} aria-hidden /> {parts.length} parts add up
    </p>
  );
}

/**
 * What the form beside it comes to: the Commission Pool, the steps to it, and who gets what. The figure
 * follows one part, whose names are typed under it; every other name and amount waits behind one button.
 * `namesOf(part, department, roomy)` gives the names of a part, to type in.
 */
export default function ComputationResult({ values, result, split, model, namesOf }) {
  const listId = useId();
  const [listed, setListed] = useState(false);
  const start = useMemo(() => splitStart(model), [model]);
  const zoom = useZoom(model, start);

  const pieces = model.departments.flatMap((d) => d.pieces);
  const part = pieces.find((p) => p.id === zoom.id)?.part;
  const department = part && split.departments.find((d) => d.parts.some((p) => p.id === part.id));
  const follow = (next) => {
    const piece = next.id !== part?.id && pieces.find((p) => p.part.id === next.id);
    if (piece) zoom.follow(piece.id);
  };

  return (
    <section aria-label="Commission Pool and who gets it" className="@container min-w-0 rounded-2xl border border-border bg-card p-4 @[640px]/form:p-6 @[960px]/form:p-4 @[1040px]/form:p-6">
      <p className="text-sm font-semibold text-muted-foreground">Commission Pool</p>
      <p aria-label="Commission Pool" className="text-3xl leading-tight font-extrabold tracking-tight tabular-nums text-foreground @xl:text-[42px]">{formatPHP(result.pool)}</p>
      {result.pool > 0 && <AddsUp result={result} />}
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 @xl:grid-cols-4">
        <Step label={`Less VAT ${formatPercent(values.vatPercent)}`} hint="The contract value less its amount without VAT" value={formatPHP(result.vat)} />
        <Step label={`Less withholding ${formatPercent(values.withholdingPercent)}`} hint="Of the amount without VAT" value={formatPHP(result.withholding)} />
        <Step label="Commissionable Revenue" hint="What is left of the contract after VAT and withholding" value={formatPHP(result.commissionable)} />
        <Step label="Pool rate" hint="Of the Commissionable Revenue" value={formatPercent(values.poolPercent)} />
      </dl>
      <div className="mt-5 border-t border-border pt-5">
        {!start ? (
          <p className="text-sm text-muted-foreground">No Commission Department has a share yet.</p>
        ) : result.pool > 0 ? (
          <ZoomFigure model={model} zoom={zoom}>
            {!listed && !part.rest && (
              <div key={part.id}>
                <p className="mb-1.5 text-sm font-semibold text-foreground">
                  {part.label} <span className="font-normal text-muted-foreground">in {department.name}</span>
                </p>
                {namesOf(part, department, true)}
              </div>
            )}
          </ZoomFigure>
        ) : (
          <p className="rounded-xl bg-muted px-4 py-10 text-center text-sm text-muted-foreground">
            {result.contract > 0 ? "With these rates there is no Commission Pool." : "Type a contract value to see who gets what."}
          </p>
        )}
      </div>
      {start && (
        <div className="mt-4 border-t border-border pt-2">
          <Button type="button" variant="ghost" aria-expanded={listed} aria-controls={listId} onClick={() => setListed((on) => !on)} className="-ml-2.5 max-sm:h-11">
            All names and amounts <ChevronDown className={cn("transition-transform", listed && "rotate-180")} />
          </Button>
          <Reveal open={listed} id={listId}>
            <SplitLists split={split} followed={part?.id} onFollow={follow} partBody={(p, d) => namesOf(p, d, false)} className="pt-3" />
          </Reveal>
        </div>
      )}
    </section>
  );
}
