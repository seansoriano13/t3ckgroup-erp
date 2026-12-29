import { useRef } from "react";
import { useNavigate } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog";
import Avatar from "../../Avatar";
import { formatPHP } from "../../../constants/sor";
import { FULL_VIEW_WHO, MASK, OWN_AMOUNTS_ONLY, TONE, compactPHP, formatContractDate, formatPercent, projectTypeInfo, seenDepartments, shareRoleLabel } from "./commissionView";
import { DealStageBadge, EstimatedAmount, Swatch, SplitBar } from "./parts";
import DepartmentTotals from "./DepartmentTotals";
import ReleaseConditions from "./ReleaseConditions";

function Figure({ label, value, tone }) {
  return (
    <div className="min-w-0 px-4 py-3.5">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">{tone && <Swatch tone={tone} />}{label}</p>
      <p className="mt-1 truncate text-lg font-semibold tabular-nums tracking-tight text-foreground">{value}</p>
    </div>
  );
}

/** One receipt line: operator | label | amount, on a fixed grid so every column lines up. */
function Step({ op, label, value, kind }) {
  const total = kind === "total";
  const subtotal = kind === "subtotal";
  return (
    <div className={`grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-sm ${total ? "rounded-lg bg-blue-3 text-blue-12" : subtotal ? "border-t border-border" : ""}`}>
      <span className={`text-center ${total ? "text-blue-11" : "text-muted-foreground"}`}>{op}</span>
      <span className={total || subtotal ? "font-medium" : "text-muted-foreground"}>{label}</span>
      <span className={`tabular-nums ${total ? "font-semibold" : subtotal ? "font-medium text-foreground" : "text-foreground"}`}>{value}</span>
    </div>
  );
}

/**
 * One SOR's commission receipt: how its pool is worked out from the rates its
 * Contract Date anchored, and who the Sales fund goes to. Amounts follow
 * Privacy Masking.
 */
export default function DealCommissionModal({ deal, onClose, access }) {
  const titleRef = useRef(null);
  const navigate = useNavigate();
  const { canViewAllFinancials, salesPercent } = access;

  const vat = deal?.rates?.vatPercent;
  const withholding = deal?.rates?.withholdingPercent;
  const pool = deal?.rates?.poolPercent;
  const contract = deal?.contractValue || 0;
  const exVat = vat != null ? contract / (1 + vat / 100) : contract;
  const money = (n) => (canViewAllFinancials ? formatPHP(n) : MASK);
  const shares = deal?.salesRoleShares || [];
  const positionShares = deal?.positionShares || [];
  // An SOR can carry its own Department Allocation, so its Sales percentage comes from the SOR itself.
  const dealSalesPercent = deal?.departmentShares?.find((d) => d.isSales)?.allocationPercent ?? salesPercent;
  // Someone in Sales has its total without the full view.
  const fund = deal?.salesShareAmount ?? deal?.departmentShares?.find((d) => d.isSales)?.amount;
  // Sales people are listed below, with their amounts where the viewer may see them.
  const ownDepartments = canViewAllFinancials
    ? []
    : seenDepartments(deal?.departmentShares).map((d) => ({ ...d, people: deal.teamShares?.filter((s) => s.department === d.name) }));
  const meta = deal ? [deal.sorCode || deal.opportunityNo, projectTypeInfo(deal.projectType)?.long ?? deal.projectType, deal.projectTitle].filter(Boolean) : [];

  const unattributed = deal?.unattributedSalesPercent || 0;

  const barParts = [
    ...shares.map((s, i) => ({ key: `${s.role}${i}`, percent: s.percent || 0, color: TONE[s.role]?.solid })),
    ...(unattributed > 0 ? [{ key: "unattributed", percent: unattributed, color: "var(--mauve-6)" }] : []),
  ];

  return (
    <Dialog open={!!deal} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-lg" initialFocus={titleRef}>
        {deal && (
          <>
            <DialogHeader className="mx-0 mt-0 gap-1 px-6 pb-4 pt-6 pr-12">
              <div className="mb-1"><DealStageBadge deal={deal} /></div>
              <DialogTitle ref={titleRef} tabIndex={-1} className="text-lg font-semibold tracking-tight outline-none">{deal.clientName}</DialogTitle>
              <DialogDescription className="truncate text-xs">{meta.join(" · ")}</DialogDescription>
            </DialogHeader>

            <div className="min-h-0 space-y-6 overflow-y-auto px-6 pb-6 max-md:!flex-1 max-md:!shrink md:max-h-[62dvh]">
              <div className="grid grid-cols-3 divide-x divide-border rounded-xl border border-border">
                <Figure label="Contract" value={canViewAllFinancials ? compactPHP(contract) : MASK} />
                <Figure label="Pool" tone="pool" value={canViewAllFinancials ? compactPHP(deal.commissionPool) : MASK} />
                <Figure label="Sales fund" tone="sales" value={canViewAllFinancials || fund != null ? compactPHP(fund ?? 0) : MASK} />
              </div>

              {(deal.usesOwnDepartments || deal.usesOwnHolders) && (
                <p className="rounded-lg bg-amber-3 px-3 py-2 text-xs text-amber-11">
                  This SOR uses its own {[deal.usesOwnDepartments && "Department Allocation", deal.usesOwnHolders && "Position Holders"].filter(Boolean).join(" and ")}.
                </p>
              )}

              {positionShares.length > 0 && (
                <section>
                  <h4 className="mb-2 text-sm font-semibold text-foreground">Your Position Holder share</h4>
                  <ul className="divide-y divide-border">
                    {positionShares.map((s) => (
                      <li key={`${s.department}-${s.position}`} className="flex items-center justify-between gap-4 py-2 text-sm">
                        <span className="text-muted-foreground">
                          {s.position} · {s.department} · {formatPercent(s.percent)}
                        </span>
                        <EstimatedAmount mine className="font-medium">{formatPHP(s.amount)}</EstimatedAmount>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <DepartmentTotals departments={ownDepartments} headingLevel="h4" />

              <section>
                <h4 className="mb-2 text-sm font-semibold text-foreground">How the pool is worked out</h4>
                <Step op="" label="Contract value" value={money(contract)} />
                <Step op="−" label={`VAT ${vat ?? "—"}%`} value={money(contract - exVat)} />
                <Step op="−" label={`Withholding ${withholding ?? "—"}%`} value={money(exVat - (deal.commissionableRevenue || 0))} />
                <Step op="=" label="Commissionable Revenue" value={money(deal.commissionableRevenue)} kind="subtotal" />
                <Step op="×" label="Pool rate" value={`${pool ?? "—"}%`} />
                <Step op="=" label="Commission Pool" value={money(deal.commissionPool)} kind="total" />
                {!canViewAllFinancials && (
                  <p className="mt-2 text-xs text-muted-foreground" title={FULL_VIEW_WHO}>{OWN_AMOUNTS_ONLY}</p>
                )}
              </section>

              <section>
                <div className="mb-3 flex items-baseline justify-between">
                  <h4 className="text-sm font-semibold text-foreground">Who gets the Sales fund</h4>
                  <span className="text-xs text-muted-foreground">{dealSalesPercent}% of the pool</span>
                </div>
                <SplitBar parts={barParts} className="h-2" />
                <ul className="mt-3 divide-y divide-border">
                  {shares.map((s, i) => (
                    <li key={`${s.role}${i}`} className="flex items-center justify-between gap-4 py-2.5">
                      <span className="flex min-w-0 items-center gap-3">
                        {s.employee ? (
                          <Avatar employeeId={s.employee.id} name={s.employee.name} src={s.employee.avatar_path || s.employee.avatarPath} size="md" />
                        ) : (
                          <span className="h-8 w-8 shrink-0 rounded-xl border border-dashed border-border" aria-hidden />
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-foreground">{s.employee?.name ?? "Unassigned"}</span>
                          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Swatch tone={s.role} />
                            {shareRoleLabel(s.role)}
                            {s.percent != null && ` · ${formatPercent(s.percent)}`}
                          </span>
                        </span>
                      </span>
                      {s.amount != null ? (
                        <EstimatedAmount mine={s.employee?.id === access.user?.id} className="shrink-0 text-sm font-medium">{formatPHP(s.amount)}</EstimatedAmount>
                      ) : (
                        <span className="shrink-0 text-sm font-medium text-foreground">{MASK}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {unattributed > 0 && (
                  <p className="mt-2 rounded-lg bg-amber-3 px-3 py-2 text-xs text-amber-11">
                    {canViewAllFinancials ? formatPHP(deal.unattributedSalesAmount) : `${formatPercent(unattributed)} of the Sales fund`} isn&apos;t going to anyone yet — a role on this SOR has no one assigned.
                  </p>
                )}
              </section>

              <ReleaseConditions opportunityId={deal.id} />
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-muted/40 px-6 py-3.5">
              <span className="text-xs text-muted-foreground">
                {deal.contractDate ? `Rates as of ${formatContractDate(deal.contractDate)}` : "Live rates · no Contract Date yet"}
              </span>
              <Button type="button" variant="outline" size="sm" onClick={() => navigate(`/sors?open=sor:${deal.id}`)}>
                Open SOR <ArrowUpRight />
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
