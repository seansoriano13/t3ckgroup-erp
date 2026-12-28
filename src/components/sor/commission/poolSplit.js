// How a Commission Pool splits: departments, and the parts of each. The Pool and Computation tabs and the
// printed sheet draw and list the same split. `amount` is null wherever the viewer may not see pesos
// (ADR 0065); the percentages are then all there is.
import { formatPHP } from "../../../constants/sor";
import { departmentColor, formatPercent, isFundPosition, shareRoleLabel, SHARE_ROLES } from "./commissionView";

const NOT_SET = "No position set yet";

/** One department. What its parts leave over becomes a part of its own, so they are always the whole department. */
function department({ key, name, percent, amount = null, parts, rest = {} }) {
  const left = Math.max(0, 100 - parts.reduce((sum, p) => sum + p.percent, 0));
  const restAmount = amount == null ? null : (rest.amount ?? 0);
  const all = left > 0.001 || restAmount > 0.004 ? [...parts, { key: "rest", label: rest.label ?? NOT_SET, percent: left, amount: restAmount, rest: true }] : parts;
  return {
    key,
    name,
    percent,
    amount,
    color: departmentColor({ key, name }),
    parts: all.map((p, index) => ({ people: [], ...p, id: `${key}/${p.key ?? p.label}`, index, percentOfPool: (percent * p.percent) / 100 })),
  };
}

/** A Commission Computation, worked out (computeCommission). */
export const computationSplit = (result) => ({
  amount: result.pool,
  departments: result.departments.map((d) => department({ ...d, rest: { amount: d.unassigned } })),
});

/** What each person has in one Sales role, over all the SORs, biggest first. */
function peopleInRole(shares) {
  const people = new Map();
  for (const { employee, amount } of shares) {
    const key = employee?.id ?? null;
    const known = people.get(key) ?? { name: employee?.name ?? "Former employee", amount: 0 };
    people.set(key, { ...known, amount: known.amount + (Number(amount) || 0) });
  }
  return [...people.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

/**
 * The Commission Pool of every SOR on the page. `totals` and `ledger` are the dashboard's; `setUp` the
 * departments with their Positions. Positions always take their percentage of the department's money,
 * whatever share one SOR gave that department. Sales is added up role by role, because its split depends
 * on each SOR's Project Type; without amounts it stays in one piece.
 * Without the full view a department may still have its total (the viewer's own), never its parts.
 */
export function poolSplit({ totals, total, ledger, setUp, fullView }) {
  const roleTotals = SHARE_ROLES.map((r) => {
    const people = peopleInRole(ledger.flatMap((d) => d.salesRoleShares ?? []).filter((s) => s.role === r.key));
    return { role: r.key, people, amount: people.reduce((sum, p) => sum + p.amount, 0) };
  }).filter((r) => r.amount > 0);
  return {
    amount: fullView ? total : null,
    departments: totals.map((t) => {
      const own = (d) => (fullView ? d : { ...d, amount: t.amount ?? null });
      const known = setUp.find((d) => d.name === t.name);
      const amount = fullView ? Number(t.amount) || 0 : null;
      // What it really got: an SOR may give a department a share of its own.
      const percent = fullView && total > 0 ? (amount / total) * 100 : Number(t.allocationPercent) || 0;
      const base = { key: known?.key ?? t.name, name: t.name, percent, amount };
      if (t.isSales) {
        if (!fullView || !amount) return own(department({ ...base, parts: [{ key: "sales", label: "Split by Project Type", percent: 100, amount }] }));
        const named = roleTotals.reduce((sum, r) => sum + r.amount, 0);
        return department({
          ...base,
          parts: roleTotals.map((r) => ({ key: r.role, label: shareRoleLabel(r.role), percent: (r.amount / amount) * 100, amount: r.amount, people: r.people })),
          rest: { label: "Not named yet", amount: Math.max(0, amount - named) },
        });
      }
      const parts = (known?.positions ?? []).map((p) => ({
        key: p.id,
        label: p.name,
        percent: p.percent,
        amount: amount == null ? null : (amount * p.percent) / 100,
        fund: isFundPosition(p.name),
      }));
      return own(department({ ...base, parts, rest: { amount: amount == null ? null : amount - parts.reduce((sum, p) => sum + p.amount, 0) } }));
    }),
  };
}

/** Pesos when they may be shown, the share of the pool when not. */
export const figureOf = (item) => (item.amount == null ? formatPercent(item.percentOfPool ?? item.percent) : formatPHP(item.amount));
