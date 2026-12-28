// What the commission zoom shows: one path from the contract to the pool, a department and one person
// (#1904). `zoomModel` reads one SOR; splitZoom.js makes the same model of the Pool and Computation tabs.
// A share this viewer may see has an `amount` in it, and then also what is `paid` and its `cuts`; the
// others have a percentage only, and nothing here fills in what is missing. Pure: no React, no sizes in pixels.
import { formatPHP } from "../../../../constants/sor";
import { colourDepartments, cutName, cutNames, formatPercent, paidIfRegular, shareRoleLabel } from "../commissionView";
import { paidInAll, warrantySentence } from "../warrantyView";
import { inkOn } from "./zoomColours";

export const PERSON_LEVEL = 3;
export const POOL_LEVEL = 1;

const HIDDEN = "Amount hidden";
const NO_VALUE = "No value yet";

const firstName = (name) => name.trim().split(/\s+/)[0];
export const FUND_NOTE = "A department's reserve fund is never paid to a person.";

/** Shorter ways to write a department's name, longest first. */
export function shortNames(name) {
  const words = name.split(/\s+/);
  const initials = words.length > 1 ? words.map((w) => w[0]).join("") : null;
  return [...new Set([name, words.filter((w) => !/^(sales|department)$/i.test(w)).join(" ") || name, words[0], initials].filter(Boolean))];
}

const total = (list, of) => list.reduce((sum, x) => sum + of(x), 0);

/**
 * One SOR as commission_sor_view sent it (`view`): the departments and, in each, its pieces: a person per
 * share, a position nobody holds, the reserve fund, and what no position was given. Together they are the
 * whole department. The words that differ from one screen to another come with the model: `top` (the first
 * level), `inside` (what the pieces are called), `kept` (the last level's bright piece) and `says`.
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
        // The part of this share that waits for the warranty (#1912), with what is paid of it.
        warranty: priced ? share.warranty : undefined,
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
    rates: split.rates,
    heldState: view.conditions.warrantyHold?.state,
    // Only the full view has these.
    contract: money(split.contractValue),
    revenue: money(split.commissionableRevenue),
    pool: money(split.commissionPool),
    top: { title: "The contract", short: "Contract", rule: "What the client pays" },
    inside: { plural: "People", tap: "Tap a person to follow them.", alone: (p) => `${p.label}, before any cuts.` },
    kept: (p) => (p.kind === "person" ? (view.settled ? "Paid" : "To be paid") : "Kept"),
    says: (department, p) => sorSentence(view, departments, department, p),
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

/** `percent` in words after a name, and the name alone. A total over several rates has no one percentage. */
const rated = (name, percent) => (percent == null ? [name] : [`${name} ${formatPercent(percent)}`]);

/**
 * The first level: tax, the pool and what the company keeps. The shares come from the rates alone, so they
 * are there for everyone and give nothing away; where the model has its own `beforeVat`, from the amounts.
 */
function contractPieces({ rates, contract, revenue, pool, ...model }) {
  const { vatPercent, withholdingPercent, poolPercent } = rates;
  const full = contract != null;
  const beforeVat = model.beforeVat ?? (full ? contract / (1 + vatPercent / 100) : null);
  const byAmount = full && model.beforeVat != null;
  const vat = byAmount ? 1 - beforeVat / contract : vatPercent / (100 + vatPercent);
  const withholding = byAmount ? (beforeVat - revenue) / contract : (1 - vat) * (withholdingPercent / 100);
  const poolShare = byAmount ? pool / contract : (1 - vat - withholding) * (poolPercent / 100);
  const peso = (value) => (full ? [formatPHP(value)] : []);
  return endToEnd([
    { id: "vat", names: [...rated("VAT", vatPercent), "VAT"], figures: peso(contract - beforeVat), size: vat, tone: "tax" },
    { id: "withholding", names: [...rated("Withholding", withholdingPercent), ...rated("Withheld", withholdingPercent), ...(withholdingPercent == null ? [] : [formatPercent(withholdingPercent)])], figures: peso(beforeVat - revenue), size: withholding, tone: "plain" },
    { id: "pool", names: ["The pool"], figures: full ? peso(pool) : [formatPercent(poolPercent)], size: poolShare, tone: "bright", on: true },
    { id: "rest", names: ["The company keeps the rest", "The company's part", "The rest"], figures: peso(revenue - pool), size: 1 - vat - withholding - poolShare, tone: "plain" },
  ]).filter((p) => p.size > 0);
}

const HELD_WORDS = { waiting: ["Waits for the warranty", "Waits"], partly_returned: ["The part kept back", "Kept back"], returned: ["The part kept back", "Kept back"], not_returned: ["Never returned"] };

/** The last level: who shares a position (`within`), or what one share comes to after its cuts. */
function lastPieces(model, piece) {
  if (piece.within?.length) return endToEnd(piece.within.map((w, i) => ({ id: `${piece.id}/${i}`, names: w.names, figures: [formatPHP(w.amount)], size: w.amount, on: piece.within.length === 1 })));
  if (!(piece.amount > 0)) return endToEnd([{ id: "share", names: [piece.amount != null ? model.kept(piece) : model.priced ? HIDDEN : NO_VALUE, "Hidden"], figures: [], size: 1, tone: "bright", on: true }]);
  return endToEnd([
    { id: "paid", names: [model.kept(piece)], figures: [formatPHP(piece.paid)], size: piece.paid, tone: "bright", on: true },
    ...piece.cuts.map((cut, i) => ({ id: `${cut.key}-${i}`, names: cutNames(cut), figures: [`−${formatPHP(cut.amount)}`, ...(cut.percent == null ? [] : [formatPercent(cut.percent)])], size: cut.amount, tone: "cut" })),
    ...(piece.warranty ? [{ id: "warranty", names: HELD_WORDS[model.heldState], figures: [formatPHP(piece.warranty.waits)], size: piece.warranty.waits, tone: "plain" }] : []),
  ]).filter((p) => p.size > 0);
}

/**
 * The four levels of one path. Each has its title, its amount and rule in words, and `pieces` from 0 to 1.
 * The piece that is `on` opens into the next level. `names` and `figures` go from long to short, for
 * whatever fits. `follow` is the piece a tap leads to, only where the viewer may see it.
 */
export function zoomLevels(model, id) {
  const department = departmentOf(model, id);
  const person = department.pieces.find((p) => p.id === id);
  const { poolPercent } = model.rates;
  const amount = (value) => (value != null ? formatPHP(value) : model.priced ? HIDDEN : NO_VALUE);
  const figures = (value, percent) => (value == null ? [formatPercent(percent)] : [formatPHP(value), formatPercent(percent)]);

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
        d.pieces.map((p) => ({ ...p, about: [p.name, p.label, p.amount != null ? formatPHP(p.amount) : `${formatPercent(p.percent)} of ${d.name}`].filter(Boolean).join(", "), size: p.percent, on: p.id === id, follow: p.seen ? p.id : undefined })),
      ),
    })),
  ).filter((p) => p.size > 0);

  const people = endToEnd(
    department.pieces.map((p) => ({
      ...p,
      names: p.names ?? (p.kind === "person" && !p.mine ? [p.name, firstName(p.name)] : p.kind === "unfilled" ? [`${p.name}: ${p.label}`, p.name] : [p.name]),
      figures: figures(p.amount, p.percent),
      size: p.percent,
      on: p.id === id,
      follow: p.seen ? p.id : undefined,
    })),
  );

  const of = `of ${department.name}`;
  return [
    { key: "contract", ...model.top, amount: amount(model.contract), pieces: contractPieces(model) },
    { key: "pool", title: "The pool", short: "Pool", rule: `${formatPercent(poolPercent)} after VAT and withholding`, step: formatPercent(poolPercent), amount: amount(model.pool), inside: `${model.inside.plural} in the pool`, pieces: departments },
    { key: "department", title: department.name, short: department.name, rule: `${formatPercent(department.percent)} of the pool`, step: formatPercent(department.percent), amount: amount(department.amount), inside: `${model.inside.plural} in ${department.name}`, pieces: people },
    {
      key: "person",
      title: person.name,
      short: person.kind === "person" && !person.mine ? firstName(person.name) : person.name,
      rule: `${formatPercent(person.percent)} ${of}${person.kind === "person" ? `, ${person.label}` : ""}`,
      step: formatPercent(person.percent),
      amount: amount(person.amount),
      pieces: lastPieces(model, person),
    },
  ].map((level) => ({
    ...level,
    color: department.color,
    ink: department.ink,
    pieces: level.pieces.map((p) => ({ ...p, about: [p.kind === "unfilled" ? p.name : p.names[0], p.label, ...(p.tone === "cut" ? p.figures.slice(0, 1) : p.figures)].filter(Boolean).join(", ") })),
  }));
}

/** What the piece followed gets, and why, as `[sentence, note]`. */
export function personSentence(model, id) {
  const department = departmentOf(model, id);
  return model.says(department, department.pieces.find((p) => p.id === id));
}

/** The same for one SOR: with why anything was cut. */
function sorSentence({ settled, mine, conditions }, departments, department, p) {
  const share = `${formatPercent(p.percent)} of ${department.name}`;
  if (p.kind === "unfilled" || p.kind === "rest") {
    const stays = p.amount == null ? "Its share stays with the company." : `Its ${formatPHP(p.amount)} stays with the company.`;
    return [p.kind === "rest" ? `${share} has no position yet.` : `No one holds ${p.label} yet.`, stays];
  }
  if (p.kind === "fund") return [`The fund keeps ${p.amount == null ? share : formatPHP(p.amount)}.`, FUND_NOTE];
  const gets = p.mine ? "get" : "gets";
  if (p.amount == null) {
    return [`${p.name} ${gets} ${share}.`, `${p.label}. ${p.seen ? "There is no amount until the SOR has a contract value." : "The amount shows only to them, their head and Management."}`];
  }
  const cuts = p.cuts.map((c) => `${cutName(c)}: less ${formatPHP(c.amount)}. ${/[.!?]$/.test(c.reason) ? c.reason : `${c.reason}.`}`);
  // An estimate says nothing about cuts it may not show, only when it is paid.
  const why = cuts.length ? `${settled ? "" : "An estimate. "}${cuts.join(" ")}` : settled ? "Nothing was cut." : `An estimate. ${paidIfRegular(p.mine)}`;
  const shares = p.mine ? departments.flatMap((d) => d.pieces).filter((x) => x.mine).length : 1;
  const inAll = shares > 1 ? ` With your other share${shares > 2 ? "s" : ""} you ${settled ? "are paid" : "would get"} ${formatPHP(paidInAll(mine))} on this SOR.` : "";
  const later = warrantySentence(p.warranty, conditions.warrantyHold, p.mine);
  return [`${p.name} ${settled ? (p.mine ? "are paid" : "is paid") : "would get"} ${formatPHP(p.paid)}.`, `${p.label}. ${why}${later}${inAll}`];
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
      department.pieces.filter((p) => p.seen).length > 1 ? model.inside.tap : model.inside.alone(person),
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
