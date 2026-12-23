// The Commission Computation: one contract value split down to each person, in whole centavos, so
// the parts on the screen and on the printed sheet always add up to the Commission Pool.
import { calculateCommissionPool, calculateCommissionableRevenue } from "./commission";

/** Pesos to whole centavos. The tiny push keeps 1.005 from landing a centavo short in floating point. */
const toCentavos = (pesos) => Math.round((Number(pesos) || 0) * 100 + 1e-6);
const toPesos = (centavos) => centavos / 100;

/**
 * Splits whole centavos by percentages. Each part is rounded down, then the centavos left over go one
 * by one to the parts that lost the most, so the parts add up to what the percentages are of the total.
 */
export function splitCentavos(total, percents) {
  const exact = percents.map((p) => (total * (Number(p) || 0)) / 100);
  const parts = exact.map((x) => Math.floor(x + 1e-9));
  const wanted = Math.round(exact.reduce((sum, x) => sum + x, 0));
  const byLoss = exact
    .map((x, i) => ({ i, lost: x - parts[i], size: x }))
    .sort((a, b) => b.lost - a.lost || b.size - a.size || a.i - b.i);
  let left = wanted - parts.reduce((sum, x) => sum + x, 0);
  for (let n = 0; left > 0; n += 1, left -= 1) parts[byLoss[n % byLoss.length].i] += 1;
  return parts;
}

/**
 * Works one computation out. `departments` is `[{ key, name, percent, parts: [{ key, label, percent,
 * fund, names }] }]`; several names on one part share it evenly. What no part covers is `unassigned`.
 * Never throws on half-typed input: an empty amount or rate counts as zero.
 */
export function computeCommission({ contractValue, vatPercent, withholdingPercent, poolPercent, departments = [] }) {
  const rates = { vatPercent: Number(vatPercent) || 0, withholdingPercent: Number(withholdingPercent) || 0 };
  const contract = toCentavos(contractValue);
  const withoutVat = toCentavos(toPesos(contract) / (1 + rates.vatPercent / 100));
  const revenue = calculateCommissionableRevenue(toPesos(contract), rates);
  const commissionable = toCentavos(revenue);
  const pool = toCentavos(calculateCommissionPool(revenue, Number(poolPercent) || 0));

  const amounts = splitCentavos(pool, departments.map((d) => d.percent));
  const shares = departments.map((department, i) => {
    const parts = splitCentavos(amounts[i], department.parts.map((p) => p.percent));
    return {
      ...department,
      amount: toPesos(amounts[i]),
      unassigned: toPesos(amounts[i] - parts.reduce((sum, x) => sum + x, 0)),
      parts: department.parts.map((part, j) => {
        const names = (part.names ?? []).map((n) => n.trim()).filter(Boolean);
        const each = splitCentavos(parts[j], names.map(() => 100 / names.length));
        return {
          ...part,
          amount: toPesos(parts[j]),
          percentOfPool: ((Number(department.percent) || 0) * (Number(part.percent) || 0)) / 100,
          people: names.map((name, k) => ({ name, amount: toPesos(each[k]) })),
        };
      }),
    };
  });

  return {
    contract: toPesos(contract),
    vat: toPesos(contract - withoutVat),
    withoutVat: toPesos(withoutVat),
    withholding: toPesos(withoutVat - commissionable),
    commissionable: toPesos(commissionable),
    pool: toPesos(pool),
    departments: shares,
    unassigned: toPesos(pool - amounts.reduce((sum, x) => sum + x, 0)),
  };
}

/** The number a saved computation goes by. */
export const computationNumber = (number) => `CC-${String(number).padStart(4, "0")}`;

const plain = (text) => String(text ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Other saved computations of the same client and project: the same commission may already be paid. */
export function sameProject(saved, { id = null, clientName, projectTitle }) {
  if (!plain(clientName) || !plain(projectTitle)) return [];
  return saved.filter((c) => c.id !== id && plain(c.clientName) === plain(clientName) && plain(c.projectTitle) === plain(projectTitle));
}
