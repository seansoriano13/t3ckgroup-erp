// What the commission zoom shows: one path from the contract to the pool, a department and one person
// (#1904). `view` is what commission_sor_view sent. A share this viewer may see has an `amount` in it, and
// then also what is `paid` and its `cuts`; the others have a percentage only, and nothing here fills in
// what is missing. Pure: no React, no sizes in pixels.
import { formatPHP } from "../../../../constants/sor";
import { colourDepartments, formatPercent, paidIfRegular, shareRoleLabel } from "../commissionView";
import { inkOn, shortNames } from "../dial/dialModel";

export const PERSON_LEVEL = 3;
export const POOL_LEVEL = 1;

const HIDDEN = "Amount hidden";
const NO_VALUE = "No value yet";

/** The cuts in the order they apply, by their key in the data. */
const CUT_NAMES = {
  kpi: "KPI Score",
  sales_target: "Sales target",
  negligence: "Negligence Case",
  adjustment: "Adjustment",
  not_regular: "Not Regular",
};
const cutName = ({ key, percent }) => `${CUT_NAMES[key] ?? "Cut"}${percent == null ? "" : ` ${formatPercent(percent)}`}`;

const firstName = (name) => name.trim().split(/\s+/)[0];
const total = (list, of) => list.reduce((sum, x) => sum + of(x), 0);

/**
 * The departments and, in each, its pieces: a person per share, a position nobody holds, the reserve fund,
 * and what no position was given. Together they are the whole department.
 */
export function zoomModel(view, viewerId) {
  const { split } = view;
  if (!split) return null;
  // With no contract value every amount is zero: the percentages say more.
  const priced = !view.conditions.missing.includes("contract_value");
  const money = (amount) => (priced && amount != null ? amount : null);

  const departments = colourDepartments(split.departmentShares).map((d) => {
    const pieces = [];
    const add = (piece) => piece.percent > 0.001 && pieces.push({ ...piece, id: `${d.key ?? d.name}/${pieces.length}` });
    const person = (share, label, percent) =>
      add({
        kind: "person",
        label,
        percent,
        name: share.employee.id === viewerId ? "You" : share.employee.name,
        employeeId: share.employee.id,
        mine: share.employee.id === viewerId,
        seen: "amount" in share,
        amount: money(share.amount),
        paid: money(share.paid),
        cuts: share.cuts ?? [],
      });
    const nobody = (kind, name, label, percent, amount) => add({ kind, name, label, percent, mine: false, seen: amount != null, amount: money(amount), paid: money(amount), cuts: [] });

    if (d.isSales) {
      split.salesRoleShares.forEach((s) => person(s, shareRoleLabel(s.role), s.percent));
      nobody("unfilled", "No one yet", "Sales roles", split.unattributedSalesPercent, split.unattributedSalesAmount ?? restOf(d, split.unattributedSalesPercent));
    } else {
      for (const p of d.positions ?? []) {
        if (p.isFund) nobody("fund", "Reserve fund", p.name, p.allocationPercent, p.amount);
        p.holders.forEach((h) => person(h, p.name, (p.allocationPercent * h.percent) / 100));
        if (!p.isFund) nobody("unfilled", "No one yet", p.name, (p.allocationPercent * p.unattributedPercent) / 100, p.amount == null ? null : (p.amount * p.unattributedPercent) / 100);
      }
      const left = 100 - total(d.positions ?? [], (p) => p.allocationPercent);
      nobody("rest", "Not set up", "No position yet", left, restOf(d, left, split.fullView));
    }
    return { key: d.key ?? d.name, name: d.name, percent: d.allocationPercent, amount: money(d.amount), color: d.color, ink: inkOn(d.color), pieces };
  });

  return {
    departments,
    priced,
    settled: view.settled,
    rates: split.rates,
    // Only the full view has these.
    contract: money(split.contractValue),
    revenue: money(split.commissionableRevenue),
    pool: money(split.commissionPool),
    mine: view.mine,
  };
}

/** What is left of a department, for whoever sees its people: its head, and the full view. */
function restOf(department, percent, seesPeople = department.isHead) {
  return (seesPeople || department.isHead) && department.amount != null ? (department.amount * percent) / 100 : null;
}

const allPieces = (model) => model.departments.flatMap((d) => d.pieces);
const departmentOf = (model, id) => model.departments.find((d) => d.pieces.some((p) => p.id === id));
const biggest = (model, pieces) => [...pieces].sort((a, b) => b.percent * departmentOf(model, b.id).percent - a.percent * departmentOf(model, a.id).percent)[0];

/** Where someone starts: on themselves (or on `employeeId`), and with no share there on the pool. Null when nothing is set up. */
export function zoomStart(model, employeeId = null) {
  const pieces = allPieces(model);
  const own = pieces.filter((p) => (employeeId ? p.employeeId === employeeId : p.mine));
  if (own.length) return { id: biggest(model, own).id, step: PERSON_LEVEL };
  const first = pieces.find((p) => p.seen && p.kind === "person") ?? pieces.find((p) => p.kind === "person") ?? pieces[0];
  return first ? { id: first.id, step: POOL_LEVEL } : null;
}

/** The piece that a tap on a department follows: the one already followed, the viewer's own, else the first they may see. */
export function pieceIn(model, departmentKey, currentId) {
  const { pieces } = model.departments.find((d) => d.key === departmentKey);
  return (pieces.find((p) => p.id === currentId) ?? pieces.find((p) => p.mine) ?? pieces.find((p) => p.seen))?.id;
}

/** Lays pieces end to end: `[from, to]` of the level, 0 to 1. */
function endToEnd(pieces) {
  const whole = total(pieces, (p) => p.size) || 1;
  let at = 0;
  return pieces.map((p) => {
    const from = at;
    at += p.size / whole;
    return { ...p, from, to: at };
  });
}

/**
 * The four levels of one path. Each has its title, its amount and rule in words, and `pieces` from 0 to 1.
 * The piece that is `on` opens into the next level. `names` and `figures` go from long to short, for
 * whatever fits. `follow` is the piece a tap leads to, only where the viewer may see it.
 */
export function zoomLevels(model, id) {
  const department = departmentOf(model, id);
  const person = department.pieces.find((p) => p.id === id);
  const { vatPercent, withholdingPercent, poolPercent } = model.rates;
  const amount = (value) => (value != null ? formatPHP(value) : model.priced ? HIDDEN : NO_VALUE);
  const figures = (value, percent) => (value == null ? [formatPercent(percent)] : [formatPHP(value), formatPercent(percent)]);

  // The shares of the contract come from the rates alone, so they are there for everyone and give nothing away.
  const vat = vatPercent / (100 + vatPercent);
  const withholding = (1 - vat) * (withholdingPercent / 100);
  const pool = (1 - vat - withholding) * (poolPercent / 100);
  const peso = (value) => (value == null ? [] : [formatPHP(value)]);
  const full = model.contract != null;
  const beforeVat = full ? model.contract * (1 - vat) : null;
  const contract = endToEnd([
    { id: "vat", names: [`VAT ${formatPercent(vatPercent)}`, "VAT"], figures: peso(full ? model.contract - beforeVat : null), size: vat, tone: "tax" },
    { id: "withholding", names: [`Withholding ${formatPercent(withholdingPercent)}`, formatPercent(withholdingPercent)], figures: peso(full ? beforeVat - model.revenue : null), size: withholding, tone: "plain" },
    { id: "pool", names: ["The pool"], figures: full ? [formatPHP(model.pool)] : [formatPercent(poolPercent)], size: pool, tone: "bright", on: true },
    { id: "rest", names: ["The company keeps the rest", "The company's part", "The rest"], figures: peso(full ? model.revenue - model.pool : null), size: 1 - vat - withholding - pool, tone: "plain" },
  ]).filter((p) => p.size > 0);

  const departments = endToEnd(
    model.departments.map((d) => ({
      id: d.key,
      names: shortNames(d.name),
      figures: figures(d.amount, d.percent),
      size: d.percent,
      color: d.color,
      ink: d.ink,
      on: d === department,
      follow: pieceIn(model, d.key, d.pieces.some((p) => p.seen) ? id : null),
      slices: endToEnd(
        d.pieces.map((p) => ({ ...p, about: [p.name, p.label, p.amount != null ? formatPHP(p.amount) : `${formatPercent(p.percent)} of ${d.name}`].join(", "), size: p.percent, on: p.id === id, follow: p.seen ? p.id : undefined })),
      ),
    })),
  ).filter((p) => p.size > 0);

  const people = endToEnd(
    department.pieces.map((p) => ({
      ...p,
      names: p.kind === "person" && !p.mine ? [p.name, firstName(p.name)] : p.kind === "unfilled" ? [`${p.name}: ${p.label}`, p.name] : [p.name],
      figures: figures(p.amount, p.percent),
      size: p.percent,
      on: p.id === id,
      follow: p.seen ? p.id : undefined,
    })),
  );

  const whole = person.amount > 0 ? person.amount : null;
  const kept = person.kind === "person" ? (model.settled ? "Paid" : "To be paid") : "Kept";
  const last = whole
    ? endToEnd([
        { id: "paid", names: [kept], figures: [formatPHP(person.paid)], size: person.paid, tone: "bright", on: true },
        ...person.cuts.map((cut) => ({ id: cut.key, names: [cutName(cut), CUT_NAMES[cut.key] ?? "Cut"], figures: [`−${formatPHP(cut.amount)}`], size: cut.amount, tone: "cut" })),
      ]).filter((p) => p.size > 0)
    : endToEnd([{ id: "share", names: [person.amount != null ? kept : person.seen ? NO_VALUE : HIDDEN, "Hidden"], figures: [], size: 1, tone: "bright", on: true }]);

  const of = `of ${department.name}`;
  return [
    { key: "contract", title: "The contract", short: "Contract", rule: "What the client pays", amount: amount(model.contract), pieces: contract },
    { key: "pool", title: "The pool", short: "Pool", rule: `${formatPercent(poolPercent)} after VAT and withholding`, step: formatPercent(poolPercent), amount: amount(model.pool), pieces: departments },
    { key: "department", title: department.name, short: department.name, rule: `${formatPercent(department.percent)} of the pool`, step: formatPercent(department.percent), amount: amount(department.amount), pieces: people },
    {
      key: "person",
      title: person.name,
      short: person.kind === "person" && !person.mine ? firstName(person.name) : person.name,
      rule: `${formatPercent(person.percent)} ${of}${person.kind === "person" ? `, ${person.label}` : ""}`,
      step: formatPercent(person.percent),
      amount: amount(person.amount),
      pieces: last,
    },
  ].map((level) => ({
    ...level,
    color: department.color,
    ink: department.ink,
    pieces: level.pieces.map((p) => ({ ...p, about: [p.kind === "unfilled" ? p.name : p.names[0], p.label, ...p.figures].filter(Boolean).join(", ") })),
  }));
}

/** What the person followed gets and why anything was cut, as `[sentence, note]`. */
export function personSentence(model, id) {
  const department = departmentOf(model, id);
  const p = department.pieces.find((x) => x.id === id);
  const share = `${formatPercent(p.percent)} of ${department.name}`;
  if (p.kind === "unfilled" || p.kind === "rest") {
    const stays = p.amount == null ? "Its share stays with the company." : `Its ${formatPHP(p.amount)} stays with the company.`;
    return [p.kind === "rest" ? `${share} has no position yet.` : `No one holds ${p.label} yet.`, stays];
  }
  if (p.kind === "fund") return [`The fund keeps ${p.amount == null ? share : formatPHP(p.amount)}.`, "A department's reserve fund is never paid to a person."];
  const gets = p.mine ? "get" : "gets";
  if (p.amount == null) {
    return [`${p.name} ${gets} ${share}.`, `${p.label}. ${p.seen ? "There is no amount until the SOR has a contract value." : "The amount shows only to them, their head and Management."}`];
  }
  const cuts = p.cuts.map((c) => `${cutName(c)}: less ${formatPHP(c.amount)}. ${/[.!?]$/.test(c.reason) ? c.reason : `${c.reason}.`}`);
  // An estimate says nothing about cuts it may not show, only when it is paid.
  const why = cuts.length ? cuts.join(" ") : model.settled ? "Nothing was cut." : `An estimate. ${paidIfRegular(p.mine)}`;
  const shares = p.mine ? allPieces(model).filter((x) => x.mine).length : 1;
  const inAll = shares > 1 ? ` With your other share${shares > 2 ? "s" : ""} you ${model.settled ? "are paid" : "would get"} ${formatPHP(model.mine.paid)} on this SOR.` : "";
  return [`${p.name} ${model.settled ? (p.mine ? "are paid" : "is paid") : `would ${p.mine ? "get" : "get"}`} ${formatPHP(p.paid)}.`, `${p.label}. ${why}${inAll}`];
}

/** One sentence per level, for the narrow layout. */
export function levelSentence(model, id, step) {
  if (step === PERSON_LEVEL) return personSentence(model, id);
  const department = departmentOf(model, id);
  const canGoIn = model.departments.some((d) => d !== department && d.pieces.some((p) => p.seen));
  const person = department.pieces.find((p) => p.id === id);
  return [
    ["The pool is only the thin bright line.", "The rest is tax and what the company keeps."],
    [`${department.name} gets ${formatPercent(department.percent)} of the pool.`, canGoIn ? "Tap a department to look inside it." : "The others share the rest."],
    [
      person.kind === "person" ? `${person.name} ${person.mine ? "get" : "gets"} ${formatPercent(person.percent)} of ${department.name}.` : `${person.name}: ${formatPercent(person.percent)} of ${department.name}.`,
      department.pieces.filter((p) => p.seen).length > 1 ? "Tap a person to follow them." : `${person.label}, before any cuts.`,
    ],
  ][step];
}

/** The four levels in words, for someone who cannot see the picture: `[{ title, items }]`. */
export function levelsInWords(levels) {
  return levels.map((level) => ({
    key: level.key,
    title: `${level.title}: ${level.amount}. ${level.rule}.`,
    items: level.pieces.map((p) => ({ id: p.id, text: p.about })),
  }));
}
