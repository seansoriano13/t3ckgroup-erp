import { useState } from "react";
import { Input } from "../../ui/input";
import { formatPHP } from "../../../constants/sor";
import { TONE, projectTypeInfo, shareRoleLabel, splitRows, walkFormula } from "./commissionView";
import { FormulaStep, ProjectTypeSwitch, SplitBar, Swatch } from "./parts";

/**
 * Try the formula on any contract value. For the normal view (ADR 0065): the full view has the
 * Computation tab, which also splits every department and saves. Nothing is saved here.
 */
export default function TryFormula({ access, splits }) {
  const { rates, salesPercent } = access;
  const [raw, setRaw] = useState("1,000,000");
  const [projectType, setProjectType] = useState("CP");

  const contractValue = Number(String(raw).replace(/[^\d.]/g, "")) || 0;
  const f = walkFormula({
    contractValue,
    vatPercent: rates.vat,
    withholdingPercent: rates.withholding,
    poolPercent: rates.pool,
    salesPercent,
    splits: splitRows(splits[projectType], projectType),
  });

  return (
    <section>
      <div className="mb-3">
        <h3 className="text-base font-semibold text-foreground">Try it</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Type any contract value. Nothing is saved.
        </p>
      </div>
      <div className="grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="min-w-0 space-y-5 border-b border-border p-4 sm:p-6 lg:border-b-0 lg:border-r">
          <div>
            <p id="try-formula-contract" className="text-sm font-medium text-muted-foreground">Contract value</p>
            <div className="mt-1.5 flex items-center rounded-xl border border-border bg-background px-4 focus-within:border-mauve-8 focus-within:ring-2 focus-within:ring-mauve-5">
              <span className="text-2xl font-semibold text-muted-foreground">₱</span>
              <Input
                aria-labelledby="try-formula-contract"
                inputMode="decimal"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                onBlur={() => setRaw(contractValue ? contractValue.toLocaleString("en-PH") : "")}
                className="h-14 border-0 bg-transparent px-2 text-2xl font-semibold tabular-nums text-foreground outline-none focus-visible:border-transparent focus-visible:ring-0"
              />
              <span className="shrink-0 text-xs font-medium text-muted-foreground">VAT incl.</span>
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-sm font-medium text-muted-foreground">Project Type</p>
            <ProjectTypeSwitch value={projectType} onChange={setProjectType} />
            <p className="mt-1.5 text-xs text-muted-foreground">{projectTypeInfo(projectType)?.blurb}</p>
          </div>
        </div>

        <div className="min-w-0 p-4 sm:p-6">
          <ol className="relative">
            <span aria-hidden className="absolute bottom-3 left-[11px] top-3 w-px bg-border" />
            <FormulaStep op="−" amount={formatPHP(f.vatAmount)} label={`VAT ${rates.vat}%`} hint="divided out" tone="tax" />
            <FormulaStep op="−" amount={formatPHP(f.withholdingAmount)} label={`Withholding ${rates.withholding}%`} hint="of the VAT-free amount" tone="tax" />
            <FormulaStep op="=" amount={formatPHP(f.commissionable)} label="Commissionable Revenue" strong />
            <FormulaStep op="×" amount={`${rates.pool}%`} label="Pool rate" tone="pool" />
            <FormulaStep op="=" amount={formatPHP(f.pool)} label="Commission Pool" strong />
            <FormulaStep op="×" amount={`${salesPercent}%`} label="Sales share" hint={`${100 - salesPercent}% to the other departments`} tone="sales" />
          </ol>
          <div className="mt-4 rounded-xl bg-muted/60 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-sm font-medium text-foreground">Sales fund</span>
              <span className="text-xl font-semibold tabular-nums tracking-tight text-foreground">{formatPHP(f.sales)}</span>
            </div>
            <SplitBar className="mt-3 h-2" parts={f.roles.map((x) => ({ key: x.role, percent: x.percent, color: TONE[x.role].solid }))} />
            <ul className="mt-3 space-y-2">
              {f.roles.map((x) => (
                <li key={x.role} className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <Swatch tone={x.role} />
                    <span className="text-foreground">{shareRoleLabel(x.role)}</span>
                    <span className="text-muted-foreground">{x.percent}%</span>
                  </span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{formatPHP(x.amount)}</span>
                </li>
              ))}
              {f.roles.length === 0 && <li className="text-sm text-muted-foreground">No split is set for this Project Type.</li>}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
