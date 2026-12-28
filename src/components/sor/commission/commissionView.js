import { manilaDate, manilaDayOf } from "@/lib/manilaDate.js";
// Pure helpers for the Commission Dashboard screens: period presets, the
// colour legend, the formula walked step by step, and the ledger CSV. No
// React here, so every screen file only exports components.

import { calculateCommissionableRevenue, calculateCommissionPool } from "../../../utils/commission";
import { getCurrentLocalDate } from "../../../utils/formatDate";
import { formatPHP } from "../../../constants/sor";

/** What Privacy Masking shows in place of an amount the viewer may not see. */
export const MASK = "••••••";

/** A percentage as screens show it: at most two decimals, no trailing zeros. */
export const formatPercent = (value) => `${Number(Number(value).toFixed(2))}%`;

/** The cuts of a share in the order they apply (#1908), by their key in the data. */
const CUT_NAMES = {
  kpi: "KPI Score",
  sales_target: "Sales target",
  negligence: "Negligence Case",
  adjustment: "Adjustment",
  not_regular: "Not Regular",
};
export const cutShortName = ({ key }) => CUT_NAMES[key] ?? "Cut";
/** The same for a narrow box, longest first. */
const SMALLER_CUT_NAMES = { kpi: ["KPI"], sales_target: ["Target"], negligence: ["Negligence", "Case"] };
/** "KPI Score 15%"; whoever is not Regular loses all that is left, so that one has no percentage. */
export const cutName = (cut) => `${cutShortName(cut)}${cut.percent == null ? "" : ` ${formatPercent(cut.percent)}`}`;

/** Every name of a cut from long to short, for whatever fits. */
export const cutNames = (cut) => [cutName(cut), cutShortName(cut), ...(SMALLER_CUT_NAMES[cut.key] ?? [])];

/** Said to a viewer in the normal view, with the longer wording on hover. */
export const OWN_AMOUNTS_ONLY = "You see your own amounts and your department's total.";
export const FULL_VIEW_WHO =
  "Contract values, pool totals, other departments' totals and other people's amounts show only to a Super Admin, the Commission Management list, the Commission Final Approvers and Finance access. The head of a department also sees each person in it.";

/** The Commission Departments whose total the database sent: the viewer's own, or all of them in the full view. */
export const seenDepartments = (shares = []) => shares.filter((d) => d.amount != null);

/** Said to a head on top of OWN_AMOUNTS_ONLY; nothing to anyone else. */
export const headNote = (departments) => {
  const names = departments.filter((d) => d.isHead).map((d) => d.name);
  return names.length === 0 ? null : `You head ${names.join(" and ")}, so you also see each person there.`;
};
export const HEAD_WHO = "On the SORs you head: outside Sales, those won while you hold the manager position. In Sales, those that name you as Sales Director.";

/** One person's total across the shares that carry their amount. */
export const ownAmount = (shares = [], employeeId) =>
  shares.filter((s) => s.employee?.id === employeeId).reduce((sum, s) => sum + (s.amount || 0), 0);

export const DATE_PRESETS = [
  { value: "ALL", label: "All time" },
  { value: "THIS_MONTH", label: "This month" },
  { value: "LAST_MONTH", label: "Last month" },
  { value: "Q1", label: "Q1 (Jan – Mar)" },
  { value: "Q2", label: "Q2 (Apr – Jun)" },
  { value: "Q3", label: "Q3 (Jul – Sep)" },
  { value: "Q4", label: "Q4 (Oct – Dec)" },
  { value: "YTD", label: "Year to date" },
];

export function getPresetDateRange(preset, now = new Date()) {
  // ADR 0039: "this month" and "today" are the Manila ones.
  const today = manilaDate(now);
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  const pad = (n) => String(n).padStart(2, "0");
  // Month-edge dates built from plain numbers, no timezone involved.
  const edge = (year, month, day) => {
    const d = new Date(Date.UTC(year, month, day));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  };
  const quarter = { Q1: ["01-01", "03-31"], Q2: ["04-01", "06-30"], Q3: ["07-01", "09-30"], Q4: ["10-01", "12-31"] }[preset];
  if (quarter) return { startDate: `${y}-${quarter[0]}`, endDate: `${y}-${quarter[1]}` };
  if (preset === "THIS_MONTH") return { startDate: edge(y, m, 1), endDate: edge(y, m + 1, 0) };
  if (preset === "LAST_MONTH") return { startDate: edge(y, m - 1, 1), endDate: edge(y, m, 0) };
  if (preset === "YTD") return { startDate: `${y}-01-01`, endDate: today };
  return null;
}

/**
 * One Commission Rate type's dated history, newest first, each row marked
 * `current` (the rate in force today: the newest one that has taken effect),
 * `scheduled` (takes effect later) or `past`. A row with no date counts as
 * already in force.
 */
export function rateTimeline(history = [], rateType, today = getCurrentLocalDate()) {
  const rows = history
    .filter((r) => r.rate_type === rateType)
    .sort((a, b) => String(b.effective_from ?? "").localeCompare(String(a.effective_from ?? "")));
  let currentFound = false;
  return rows.map((r) => {
    if (r.effective_from && r.effective_from > today) return { ...r, status: "scheduled" };
    if (currentFound) return { ...r, status: "past" };
    currentFound = true;
    return { ...r, status: "current" };
  });
}

/** One colour = one meaning on every Commission screen. Radix steps 9 (solid) / 3 (wash) / 11 (ink). */
const scale = (name) => ({ solid: `var(--${name}-9)`, wash: `var(--${name}-3)`, ink: `var(--${name}-11)` });
export const TONE = {
  tax: scale("amber"),
  pool: scale("blue"),
  sales: scale("indigo"),
  deal_owner: scale("violet"),
  closing_salesperson: scale("cyan"),
  supporting_salesperson: scale("jade"),
  sales_director: scale("orange"),
};

/** One colour per Commission Department, told apart by colour-blind readers in light and dark. */
const DEPARTMENT_COLOR = {
  sales: "var(--indigo-9)",
  operations: "var(--cyan-9)",
  administration: "var(--tomato-9)",
  human_resources: "var(--plum-9)",
  finance_accounting: "var(--teal-9)",
};
const OTHER_DEPARTMENT_COLOR = "var(--gold-9)";
const keyOfName = (name) => String(name).toLowerCase().replace(/[^a-z]+/g, "_");

/** The colour of a department, the same on every screen. Known by its key, or by its name where only that is given. */
export const departmentColor = ({ key, name }) => DEPARTMENT_COLOR[key] ?? DEPARTMENT_COLOR[keyOfName(name)] ?? OTHER_DEPARTMENT_COLOR;

/** The dashboard's departments in the order the screens show them (Sales, then by share), each with its colour. */
export const colourDepartments = (departmentTotals = []) =>
  [...departmentTotals]
    .sort((a, b) => Number(b.isSales) - Number(a.isSales) || b.allocationPercent - a.allocationPercent || a.name.localeCompare(b.name))
    .map((d) => ({ ...d, color: departmentColor(d) }));

export const SHARE_ROLES = [
  { key: "deal_owner", label: "Deal Owner" },
  { key: "closing_salesperson", label: "Closing Salesperson" },
  { key: "supporting_salesperson", label: "Supporting Sales" },
  { key: "sales_director", label: "Sales Director" },
];
export const shareRoleLabel = (key) => SHARE_ROLES.find((r) => r.key === key)?.label ?? key;

/** The Project Types that carry a Commission Split, in the order the screens show them. */
export const SPLIT_PROJECT_TYPES = [
  { value: "SSP", label: "Single", long: "Single Salesperson Project", blurb: "One salesperson carries the deal", roles: ["deal_owner", "sales_director"] },
  { value: "CP", label: "Collaborative", long: "Collaborative Project", blurb: "Deal Owner plus a supporting team", roles: ["deal_owner", "supporting_salesperson", "sales_director"] },
  { value: "STRATEGIC", label: "Strategic", long: "Strategic Project", blurb: "Originator, closer and support all named", roles: ["deal_owner", "closing_salesperson", "supporting_salesperson", "sales_director"] },
];
export const projectTypeInfo = (value) => SPLIT_PROJECT_TYPES.find((p) => p.value === value);

/** Split rows for a Project Type in a stable role order, zero rows dropped. */
export function splitRows(splits = [], projectType) {
  const roles = projectTypeInfo(projectType)?.roles ?? SHARE_ROLES.map((r) => r.key);
  return roles
    .map((role) => ({ role, label: shareRoleLabel(role), percent: Number(splits.find((s) => s.shareRole === role)?.percent) || 0 }))
    .filter((r) => r.percent > 0);
}

/**
 * The formula walked step by step, for display. Commissionable Revenue comes
 * from the real calculation in utils/commission.js; the VAT and Withholding
 * amounts are just the two differences along the way.
 */
export function walkFormula({ contractValue, vatPercent, withholdingPercent, poolPercent, salesPercent, splits = [] }) {
  const contract = Number(contractValue) || 0;
  const exVat = contract / (1 + vatPercent / 100);
  const commissionable = calculateCommissionableRevenue(contract, { vatPercent, withholdingPercent });
  const pool = calculateCommissionPool(commissionable, poolPercent);
  const sales = (pool * salesPercent) / 100;
  return {
    contract,
    vatAmount: contract - exVat,
    withholdingAmount: exVat - commissionable,
    commissionable,
    pool,
    sales,
    roles: splits.map((s) => ({ ...s, amount: (sales * s.percent) / 100 })),
  };
}

/** Pool per month, oldest first. */
export function monthlyPool(ledger = []) {
  const months = {};
  for (const deal of ledger) {
    const key = (deal.contractDate || manilaDayOf(deal.createdAt) || "").slice(0, 7);
    if (!key) continue;
    months[key] ??= {
      key,
      label: new Date(`${key}-01T00:00:00`).toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
      pool: 0,
      count: 0,
    };
    months[key].pool += deal.commissionPool || 0;
    months[key].count += 1;
  }
  return Object.values(months).sort((a, b) => a.key.localeCompare(b.key));
}

/** ₱1.25M / ₱84.2k — for summary figures where the full amount would crowd. */
export function compactPHP(n) {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  if (a >= 1e6) return `₱${(v / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e3) return `₱${(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
  return `₱${v.toFixed(0)}`;
}

export function formatContractDate(iso) {
  if (!iso) return null;
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" });
}

/** Why shares do not add up to the pool, or undefined where they do (#1898). `what`: "pool" or "pools". */
export const roundingNote = (rounding, what) =>
  rounding ? `Each share is rounded to the centavo, so together they come to ${formatPHP(Math.abs(rounding))} ${rounding < 0 ? "more" : "less"} than the ${what}.` : undefined;

/** Who did a step in a history: their name, or the app itself. */
export const actorName = (actor) => actor?.name ?? "The app";

/** The Manila day of a timestamp, as screens show it. */
export const formatDay = (at) => formatContractDate(manilaDayOf(at));

/** The fund is known by its name alone, as the database knows it (`_commission_is_fund`). */
export const isFundPosition = (name) => name.trim().toLowerCase() === "department reserve fund";

// A cell that starts with = + - @ runs as a formula in a spreadsheet: a company named "-Acme"
// opened as #NAME?. A leading apostrophe keeps it text (same rule as the memo signing list).
const csvCell = (v) => {
  let text = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

/** The Pool tab's ledger as CSV text, with a byte-order mark so Excel reads it as UTF-8. */
export function ledgerCsv(ledger = []) {
  const headers = [
    "SOR Number", "Old S0 Number", "Company", "Project Title", "Stage", "Project Type", "Contract Date", "Created Date",
    "Contract Value (PHP)", "VAT Percent", "Withholding Percent", "Commissionable Revenue (PHP)",
    "Pool Percent", "Commission Pool (PHP)", "Sales Share (PHP)",
    "Deal Owner", "Deal Owner Share (PHP)", "Closing Salesperson", "Closing Salesperson Share (PHP)",
    "Support Sales 1", "Support Sales 2", "Support Sales Total (PHP)",
    "Sales Director", "Sales Director Share (PHP)", "Unattributed Sales (PHP)",
  ];
  const esc = csvCell;
  const share = (deal, role) => deal.salesRoleShares.filter((s) => s.role === role).reduce((sum, s) => sum + s.amount, 0);

  const rows = ledger.map((deal) =>
    [
      esc(deal.sorCode || ""), esc(deal.opportunityNo || ""), esc(deal.clientName), esc(deal.projectTitle), esc(deal.status), esc(deal.projectType),
      esc(deal.contractDate || "—"), esc(deal.createdAt ? manilaDayOf(deal.createdAt) : "—"),
      (deal.contractValue || 0).toFixed(2), deal.rates?.vatPercent ?? "", deal.rates?.withholdingPercent ?? "",
      (deal.commissionableRevenue || 0).toFixed(2), deal.rates?.poolPercent ?? "",
      (deal.commissionPool || 0).toFixed(2), (deal.salesShareAmount || 0).toFixed(2),
      esc(deal.participants?.dealOwner?.name || "Unassigned"), share(deal, "deal_owner").toFixed(2),
      esc(deal.participants?.closingSales?.name || ""), share(deal, "closing_salesperson").toFixed(2),
      esc(deal.participants?.support1?.name || ""), esc(deal.participants?.support2?.name || ""),
      share(deal, "supporting_salesperson").toFixed(2),
      esc(deal.participants?.salesDirector?.name || ""), share(deal, "sales_director").toFixed(2),
      (deal.unattributedSalesAmount || 0).toFixed(2),
    ].join(","),
  );

  return "﻿" + [headers.join(","), ...rows].join("\r\n");
}

/** Downloads the ledger as an audit-ready CSV. */
export function downloadLedgerCsv(ledger = [], filename = "commission_ledger.csv") {
  const blob = new Blob([ledgerCsv(ledger)], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** The five Release Conditions in the order they are shown, with who gives each. */
export const RELEASE_CONDITIONS = {
  full_collection: { label: "Full Collection", who: "Finance" },
  finance_validation: { label: "Finance Validation", who: "Finance" },
  project_completion: { label: "Project Completion", who: "Operations" },
  hr_clearance: { label: "HR Clearance", who: "HR" },
  management_approval: { label: "Management Approval", who: "Management" },
};

export const NEVER_RELEASED = "Retail, scratch, deleted and lost SORs are never released.";

export const releaseName = ({ kind, year }) =>
  kind === "catch_up" ? `${year} catch-up` : `${kind === "may" ? "May" : "November"} ${year}`;

/** The Contract Dates a release takes: its Commission Cycle. The 2026 catch-up looks at the collected date only. */
export const releaseCycle = ({ coverageStart, coverageEnd }) =>
  coverageStart ? `${formatContractDate(coverageStart)} to ${formatContractDate(coverageEnd)}` : "Any Contract Date";

/** The hover text beside a release's two limits (ADR 0066). */
export const CYCLE_HELP = "The Contract Dates this release is for. An older SOR that has not been on a release yet joins too.";
export const CUTOFF_HELP = "The last day a client's payment counts for this release. An SOR collected later joins the next one.";

/** Why an SOR waits for a later release (#1899), besides its missing Release Conditions. */
export function waitingReasons({ waiting = [], lateFor, cycleEnd }) {
  const reasons = {
    cycle: () => `Waits for its cycle (up to ${formatContractDate(cycleEnd)})`,
    collected_late: () => `Collected too late for ${releaseName(lateFor)} (cut-off ${formatContractDate(lateFor.collectionCutoff)})`,
    release_closed: () => `The ${releaseName(lateFor)} release was already approved, so it joins the next one`,
    held_back: () => "Held back from the draft",
    paid_outside: () => "An earlier payment was marked paid outside the app on this draft, so this one waits for the next release",
  };
  return waiting.filter((key) => reasons[key]).map((key) => reasons[key]());
}

/** The one of those reasons that moved it past the release its dates fit, or undefined. */
export const lateReason = (schedule) => waitingReasons({ ...schedule, waiting: (schedule?.waiting ?? []).filter((key) => key === "collected_late" || key === "release_closed") })[0];

/** The hover text on every estimate (#1902). `mine` is the viewer's own amount. */
export const paidIfRegular = (mine = true) => `Paid only if ${mine ? "you" : "they"} are Regular when the release is approved.`;

/** An employment status as the lists show it: a deleted employee's no longer counts, and a blank one says so. */
export const employmentLabel = ({ status, removed }) => (removed ? "Former employee" : status || "No status");

/** One person's share on a release line, in words: their Sales role, or their Position. */
export const partLabel = (part) =>
  part.role
    ? `${shareRoleLabel(part.role)} ${formatPercent(part.percent)}`
    : `${part.department}: ${part.position} ${formatPercent(part.percent)}`;

/** Where a person's Received Confirmation stands (#1617). */
export const CONFIRMATION_STATE = {
  waiting: { label: "Not confirmed", theme: "amber" },
  received: { label: "Received", theme: "green" },
  disputed: { label: "In dispute", theme: "red" },
};

export const CONFIRMATION_STEP = {
  received: "Confirmed Received",
  not_received: "Said Not received",
  answered: "Finance answered",
};

export const RELEASE_STATUS = {
  draft: { label: "Draft", theme: "amber" },
  approved: { label: "Approved", theme: "blue" },
  released: { label: "Released", theme: "green" },
};

/** Whether a saved Commission Computation was paid out, and when. */
export const computationState = ({ releasedOn }) =>
  releasedOn ? { label: `Released ${formatContractDate(releasedOn)}`, theme: "green" } : { label: "Not released", theme: "amber" };

/** What an SOR still lacks, in words. */
export const missingLabel = (key) =>
  RELEASE_CONDITIONS[key]?.label ?? (key === "contract_date" ? "Contract Date" : "Contract value");
