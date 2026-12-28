// What the Computation tab's form holds, and how it starts: blank, from a saved computation, or from
// an SOR. Pure, so the screen only renders it.
import { holdsOn } from "../../../utils/commissionHolders";
import { manilaToday } from "../../../lib/manilaDate";
import { isFundPosition, projectTypeInfo, splitRows } from "./commissionView";

const SALES = "sales";

/** The Sales parts of a Project Type, keeping the names already typed on the same role. */
function salesParts(splits, projectType, old = []) {
  return splitRows(splits[projectType], projectType).map((r) => ({
    key: r.role,
    label: r.label,
    percent: r.percent,
    fund: false,
    names: old.find((p) => p.key === r.role)?.names ?? [],
  }));
}

/** Every department with its parts. A Position starts with today's company holders when they share it evenly. */
export function startingDepartments({ departments, holders = [], splits, projectType }) {
  const today = manilaToday();
  return departments.map((d) => ({
    key: d.key,
    name: d.name,
    percent: d.percent,
    parts:
      d.key === SALES
        ? salesParts(splits, projectType)
        : d.positions.map((p) => {
            const mine = holders.filter((h) => h.positionId === p.id && !h.removed && holdsOn(h, today));
            return {
              key: p.id,
              label: p.name,
              percent: p.percent,
              fund: isFundPosition(p.name),
              names: mine.every((h) => h.percent == null) ? mine.map((h) => h.name) : [],
            };
          }),
  }));
}

/** Changing the Project Type changes only how Sales is split. */
export const withProjectType = (draft, projectType, splits) => ({
  ...draft,
  projectType,
  departments: draft.departments.map((d) => (d.key === SALES ? { ...d, parts: salesParts(splits, projectType, d.parts) } : d)),
});

export const blankDraft = (base) => ({
  clientName: "",
  projectTitle: "",
  contractValue: "",
  projectType: base.projectType,
  vatPercent: String(base.rates.vat),
  withholdingPercent: String(base.rates.withholding),
  poolPercent: String(base.rates.pool),
  collectedOn: "",
  releasedOn: "",
  note: "",
  departments: startingDepartments(base),
});

export const draftOf = (saved) => ({
  clientName: saved.clientName,
  projectTitle: saved.projectTitle,
  contractValue: formatAmount(saved.contractValue),
  projectType: saved.projectType,
  vatPercent: String(saved.vatPercent),
  withholdingPercent: String(saved.withholdingPercent),
  poolPercent: String(saved.poolPercent),
  collectedOn: saved.collectedOn,
  releasedOn: saved.releasedOn,
  note: saved.note,
  departments: saved.departments,
  // Only one filled from an SOR has these (#2023).
  ...(saved.sorReference && { opportunityId: saved.opportunityId, sorReference: saved.sorReference, sorLinkId: saved.sorLinkId }),
});

/**
 * A copy to change and save as a new one: not collected or released yet. `copyOf` lets the database give it
 * the SOR of the one it came from, also when that SOR has since been deleted.
 */
export const duplicateOf = (draft, copyOf) => ({ ...draft, collectedOn: "", releasedOn: "", copyOf });

/** Fills the draft from an SOR of the ledger: its client, value, own rates and the people on it. */
export function fillFromSor(draft, deal, splits) {
  const projectType = projectTypeInfo(deal.projectType) ? deal.projectType : draft.projectType;
  const next = withProjectType(draft, projectType, splits);
  return {
    ...next,
    // The SOR is remembered; its reference is written by the database when this is saved.
    opportunityId: deal.id,
    sorReference: null,
    sorLinkId: null,
    copyOf: undefined,
    clientName: deal.clientName ?? "",
    projectTitle: deal.projectTitle ?? "",
    contractValue: formatAmount(deal.contractValue),
    vatPercent: String(deal.rates?.vatPercent ?? draft.vatPercent),
    withholdingPercent: String(deal.rates?.withholdingPercent ?? draft.withholdingPercent),
    poolPercent: String(deal.rates?.poolPercent ?? draft.poolPercent),
    departments: next.departments.map((d) =>
      d.key === SALES
        ? {
            ...d,
            parts: d.parts.map((p) => ({
              ...p,
              names: (deal.salesRoleShares ?? []).filter((s) => s.role === p.key).map((s) => s.employee?.name).filter(Boolean),
            })),
          }
        : d,
    ),
  };
}

/** What was typed as an amount, as a number: "1,000,000.50" and "₱1 000" both read. */
export function parseAmount(text) {
  const value = Number(String(text ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(value) ? value : 0;
}

export const formatAmount = (value) => (value ? Number(value).toLocaleString("en-PH", { maximumFractionDigits: 2 }) : "");

/** The draft as numbers: what is computed, saved and printed. */
export const valuesOf = (draft) => ({
  ...draft,
  contractValue: parseAmount(draft.contractValue),
  vatPercent: Number(draft.vatPercent) || 0,
  withholdingPercent: Number(draft.withholdingPercent) || 0,
  poolPercent: Number(draft.poolPercent) || 0,
  departments: draft.departments.map((d) => ({
    ...d,
    parts: d.parts.map((p) => ({ ...p, names: p.names.map((n) => n.trim()).filter(Boolean) })),
  })),
});

export const isSameDraft = (a, b) => JSON.stringify(valuesOf(a)) === JSON.stringify(valuesOf(b));

/** What keeps this from being saved, by field: `{ contractValue?, clientName?, rates? }`. Empty when nothing does. */
export function saveProblems(values) {
  const problems = {};
  if (!values.contractValue) problems.contractValue = "Type the contract value first.";
  if (!values.clientName.trim()) problems.clientName = "Type the client's name first.";
  if ([values.vatPercent, values.withholdingPercent, values.poolPercent].some((p) => p < 0 || p > 100)) problems.rates = "The rates go from 0 to 100.";
  return problems;
}
