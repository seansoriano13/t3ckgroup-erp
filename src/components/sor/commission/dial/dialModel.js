// What the Commission dial shows: departments, and the parts of each. `amount` is null on every one
// when the viewer may not see pesos (ADR 0065); the dial then shows the percentages alone.
import { formatPHP } from "../../../../constants/sor";
import { departmentColor, formatPercent, isFundPosition, shareRoleLabel, SHARE_ROLES } from "../commissionView";

/** White reads on these colours; the others take dark words. */
const WHITE_WORDS = new Set(["var(--indigo-9)", "var(--plum-9)"]);
/** The colour of words written on a department's own colour. */
export const inkOn = (color) => (WHITE_WORDS.has(color) ? "#fff" : "#17151c");

const NOT_SET = "No position set yet";

/** One department of the dial. What its parts leave over becomes a part of its own, so the ring always closes. */
function department({ key, name, percent, amount = null, parts, rest = {} }) {
  const left = Math.max(0, 100 - parts.reduce((sum, p) => sum + p.percent, 0));
  const restAmount = amount == null ? null : (rest.amount ?? 0);
  const all = left > 0.001 || restAmount > 0.004 ? [...parts, { key: "rest", label: rest.label ?? NOT_SET, percent: left, amount: restAmount, rest: true }] : parts;
  const color = departmentColor({ key, name });
  const ink = inkOn(color);
  return {
    key,
    name,
    percent,
    amount,
    color,
    ink,
    parts: all.map((p, index) => ({ people: [], ...p, id: `${key}/${p.key ?? p.label}`, index, percentOfPool: (percent * p.percent) / 100, department: { key, name, color, ink } })),
  };
}

/** A Commission Computation, worked out (computeCommission), as a dial. */
export const computationDial = (result) => ({
  amount: result.pool,
  departments: result.departments.map((d) => department({ ...d, rest: { amount: d.unassigned } })),
});

/**
 * The Commission Pool of every SOR on the page, as a dial. `totals` and `ledger` are the dashboard's;
 * `setUp` the departments with their Positions. Positions always take their percentage of the
 * department's money, whatever share one SOR gave that department. Sales is added up role by role,
 * because its split depends on each SOR's Project Type; without amounts it stays in one piece.
 * Without the full view a department may still have its total (the viewer's own), never its parts.
 */
export function poolDial({ totals, total, ledger, setUp, fullView }) {
  const roleTotals = SHARE_ROLES.map((r) => ({
    role: r.key,
    amount: ledger.flatMap((d) => d.salesRoleShares ?? []).filter((s) => s.role === r.key).reduce((sum, s) => sum + (Number(s.amount) || 0), 0),
  })).filter((r) => r.amount > 0);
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
          parts: roleTotals.map((r) => ({ key: r.role, label: shareRoleLabel(r.role), percent: (r.amount / amount) * 100, amount: r.amount })),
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

export const allParts = (dial) => dial.departments.flatMap((d) => d.parts);

/** Pesos when they may be shown, the share of the pool when not. */
export const figureOf = (item) => (item.amount == null ? formatPercent(item.percentOfPool ?? item.percent) : formatPHP(item.amount));

/** How strong each part's colour is, so neighbours stay apart. */
const STRENGTH = [100, 70, 88, 58, 78, 50];
export const partStrength = (part) => STRENGTH[part.index % STRENGTH.length];
export const partColor = (part) => (part.rest ? "var(--dial-empty)" : `color-mix(in oklab, ${part.department.color} ${partStrength(part)}%, var(--dial-shade))`);

/** One sentence about what is pointed at, as `[text, bold, text, …]`: every second piece is bold. */
export function dialSentence(dial, focus, opened) {
  const part = focus?.type === "part" && allParts(dial).find((p) => p.id === focus.id);
  const ofPool = (item) => (dial.amount == null ? " of the pool." : `, which is ${formatPercent(item.percentOfPool ?? item.percent)} of the pool.`);
  if (part) {
    if (part.rest) return [`${part.department.name}: ${part.label.toLowerCase()} for `, figureOf(part), ofPool(part)];
    if (part.fund) return [`The ${part.department.name} fund keeps `, figureOf(part), ofPool(part)];
    if (part.people.length === 1) return [`${part.people[0].name} gets `, figureOf(part), ` as ${part.label}${ofPool(part)}`];
    return [`${part.label} gets `, figureOf(part), `${ofPool(part)}${part.people.length > 1 ? ` ${part.people.length} people share it.` : ""}`];
  }
  const one = dial.departments.find((d) => d.key === (focus?.type === "department" ? focus.key : opened));
  if (one) return [`${one.name} gets `, figureOf(one), ofPool(one)];
  const [first] = dial.departments;
  if (!first) return ["No Commission Departments share the pool yet."];
  const share = Math.abs(first.percent - 50) < 0.005 ? "half" : formatPercent(first.percent);
  return dial.amount == null ? [`${first.name} gets `, share, " of the pool."] : [`${first.name} gets ${share}: `, formatPHP(first.amount), " of ", formatPHP(dial.amount), "."];
}

/** Shorter ways to write a name on the ring, longest first. */
export function shortNames(name) {
  const words = name.split(/\s+/);
  const initials = words.length > 1 ? words.map((w) => w[0]).join("") : null;
  return [...new Set([name, words.filter((w) => !/^(sales|department)$/i.test(w)).join(" ") || name, words[0], initials].filter(Boolean))];
}
