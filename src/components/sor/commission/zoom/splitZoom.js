// The commission zoom of a whole split (poolSplit.js) instead of one SOR: the Pool tab, which adds up
// every SOR on the page, and the Computation tab, which is worked out by hand. Both make the model of
// zoomModel.js. Nobody here is "You" and nothing is cut. Pure.
import { formatPHP } from "../../../../constants/sor";
import { formatPercent } from "../commissionView";
import { inkOn } from "./zoomColours";
import { FUND_NOTE, POOL_LEVEL } from "./zoomModel";

/** The most people the last level names. The others are one piece, so each keeps room for its words. */
const NAMED = 7;

const ofPool = (part) => `${formatPercent(part.percentOfPool)} of the pool`;

/** The departments of a split with their pieces, from `piecesOf(part)`. Every piece may be followed: the percentages are for everyone who sees the tab. */
const departmentsOf = (split, priced, piecesOf) =>
  split.departments.map((d) => ({
    key: d.key,
    name: d.name,
    percent: d.percent,
    amount: priced ? d.amount : null,
    color: d.color,
    ink: inkOn(d.color),
    pieces: d.parts
      .flatMap((part) =>
        piecesOf(part).map((piece, i) => {
          const amount = priced ? (piece.amount ?? null) : null;
          return { part, percent: part.percent, mine: false, seen: true, cuts: [], ...piece, amount, paid: amount, id: `${part.id}/${i}` };
        }),
      )
      .filter((piece) => piece.percent > 0.001),
  }));

/** Where it starts: on the pool, open on a department whose amount this viewer sees, else on the first one. Null with nothing to show. */
export function splitStart(model) {
  const filled = model.departments.filter((d) => d.percent > 0 && d.pieces.length > 0);
  const department = filled.find((d) => d.amount != null) ?? filled[0];
  return department ? { id: department.pieces[0].id, step: POOL_LEVEL } : null;
}

/** A Commission Computation: `result` from computeCommission, `split` its computationSplit. `released` once it has its date. */
export function computationZoom(split, result, { vatPercent, withholdingPercent, poolPercent, released }) {
  const priced = result.pool > 0;
  const waiting = "Type a contract value to see who gets what.";
  return {
    departments: departmentsOf(split, priced, (part) => {
      if (part.rest) return [{ kind: "rest", name: part.label, amount: part.amount }];
      if (part.fund) return [{ kind: "fund", name: part.label, amount: part.amount }];
      if (part.people.length === 0) return [{ kind: "unfilled", name: part.label, names: [`${part.label}: no name yet`, part.label], amount: part.amount }];
      return part.people.map((person) => ({ kind: "person", name: person.name, label: part.label, percent: part.percent / part.people.length, amount: person.amount }));
    }),
    priced,
    rates: { vatPercent, withholdingPercent, poolPercent },
    contract: priced ? result.contract : null,
    beforeVat: priced ? result.withoutVat : null,
    revenue: priced ? result.commissionable : null,
    pool: priced ? result.pool : null,
    top: { title: "The contract", short: "Contract", rule: "What the client pays" },
    inside: { plural: "People", tap: "Tap a person to follow them.", alone: (p) => (p.label ? `${p.label}.` : `${ofPool(p.part)}.`) },
    kept: (p) => ({ person: released ? "Paid" : "To be paid", fund: "Kept", rest: "Not given to a position", unfilled: "No name yet" })[p.kind],
    says(department, p) {
      const share = p.amount == null ? `${formatPercent(p.percent)} of ${department.name}` : formatPHP(p.amount);
      const note = (text) => (priced ? text : waiting);
      if (p.kind === "rest") return [`${share} has no position yet.`, note(`${ofPool(p.part)} is left in ${department.name}.`)];
      if (p.kind === "fund") return [`The fund keeps ${share}.`, note(FUND_NOTE)];
      if (p.kind === "unfilled") return [`${share} is for the ${p.name}.`, note(`No name yet. It is ${ofPool(p.part)}.`)];
      const together = p.part.people.length;
      return [`${p.name} gets ${share}.`, note(together > 1 ? `${p.label}. ${together} people share its ${ofPool(p.part)} evenly.` : `${p.label}, ${ofPool(p.part)}.`)];
    },
  };
}

/** The one value all `rows` share, or null. */
const same = (rows, of) => (rows.every((r) => of(r) === of(rows[0])) ? of(rows[0]) : null);

/** What the contracts of the full view add up to. Each SOR has the rates of its own date. */
function contractTotals(ledger) {
  const sum = (of) => ledger.reduce((all, deal) => all + of(deal), 0);
  return {
    contract: sum((d) => Number(d.contractValue) || 0),
    beforeVat: sum((d) => (Number(d.contractValue) || 0) / (1 + d.rates.vatPercent / 100)),
    revenue: sum((d) => Number(d.commissionableRevenue) || 0),
    rates: {
      vatPercent: same(ledger, (d) => d.rates.vatPercent),
      withholdingPercent: same(ledger, (d) => d.rates.withholdingPercent),
    },
  };
}

/** The people of a Sales role, the last ones together when there are too many to name. */
function withinRole(people) {
  const named = people.length > NAMED + 1 ? people.slice(0, NAMED) : people;
  const others = people.slice(named.length);
  return [
    ...named.map((p) => ({ names: [p.name, p.name.split(/\s+/)[0]], amount: p.amount })),
    ...(others.length ? [{ names: [`${others.length} others`], amount: others.reduce((sum, p) => sum + p.amount, 0) }] : []),
  ].filter((p) => p.amount > 0);
}

/**
 * The Commission Pool of every SOR on the page: `split` from poolSplit, `ledger` the dashboard's SORs,
 * `rates` those in force today. Contract amounts are in the ledger of the full view only.
 */
export function poolZoom(split, { ledger, rates }) {
  const fullView = split.amount != null;
  const priced = fullView ? split.amount > 0 : true;
  const totals = fullView && priced ? contractTotals(ledger) : null;
  const count = `${ledger.length} SOR${ledger.length === 1 ? "" : "s"}`;
  return {
    departments: departmentsOf(split, priced, (part) => {
      const kind = part.rest ? "rest" : part.fund ? "fund" : "position";
      return [{ kind, name: part.label, amount: part.amount, within: fullView && priced ? withinRole(part.people) : [] }];
    }),
    priced,
    contract: null,
    revenue: null,
    pool: totals ? split.amount : null,
    ...totals,
    rates: {
      ...(totals?.rates ?? { vatPercent: rates.vat, withholdingPercent: rates.withholding }),
      poolPercent: totals?.revenue > 0 ? (split.amount / totals.revenue) * 100 : rates.pool,
    },
    top: {
      title: "The contracts",
      short: "Contracts",
      // Without the full view the ledger holds the viewer's own SORs only: their number is not the pool's.
      rule: fullView ? `What the clients pay on ${count}` : "What the clients pay",
    },
    inside: { plural: "Positions", tap: "Tap a position to follow it.", alone: (p) => `${ofPool(p.part)}.` },
    kept: (p) => ({ rest: "Not given to anyone", fund: "Kept", position: "To whoever holds it" })[p.kind],
    says(department, p) {
      const share = p.amount == null ? `${formatPercent(p.percent)} of ${department.name}` : formatPHP(p.amount);
      const pool = `${ofPool(p.part)[0].toUpperCase()}${ofPool(p.part).slice(1)}`;
      if (p.kind === "rest") return [`${share}: ${p.name.toLowerCase()}.`, `${pool}.`];
      if (p.kind === "fund") return [`The fund keeps ${share}.`, FUND_NOTE];
      if (p.part.key === "sales") return [`${department.name} gets ${ofPool(p.part)}.`, "Who gets what in it depends on each SOR's Project Type."];
      const shared = p.within.length > 0 ? `${p.part.people.length === 1 ? "One person has" : `${p.part.people.length} people share`} it over ${count}.` : "Each SOR gives it to whoever holds the position there.";
      return [`${p.name} gets ${share}.`, `${pool}.${p.amount == null ? "" : ` An estimate. ${shared}`}`];
    },
  };
}
