// Reads one OPEX Report from Odoo (#1244, spec #1241): the S0's Project tags,
// its P0 lines and its expenses. Read-only. The rules live in opexReadMath.ts.
//
// Speed: Odoo lets through about 5 calls a second and queues the rest (#1266), so
// each call saved is about 0.2 s. A report is four calls: the S0's own price, its
// Project tags, the P0 lines with their P0, tag names and bills, and the expenses.
// Each call and each round is timed (stepTimer.ts) so the function logs show
// which part is slow.

import { callOdoo, linkedName, NAMED, normalizePoNumber, readTree } from "./odoo.ts";
import {
  analyticIds,
  analyticLinePlanColumn,
  findProjectsPlanId,
  findProjectTags,
  mentionsS0,
  sharesFromDistribution,
} from "./odooProjectTags.ts";
import { codeFromAccountLabel, costFromAnalyticAmount, EXPENSE_DOMAIN, expenseGroup, readP0Line } from "./opexReadMath.ts";
import { createStepTimer, type StepTimer } from "./stepTimer.ts";
import { onceUntilFailure } from "./onceUntilFailure.ts";

type Row = Record<string, unknown>;

const labelOf = (v: unknown): string => (Array.isArray(v) ? String(v[1] ?? "") : "");

// The Projects plan and its analytic column do not change while a function is
// warm: look them up once.
const projectsPlanOnce = onceUntilFailure(async () => {
  const planId = await findProjectsPlanId();
  return { planId, column: planId === null ? null : await analyticLinePlanColumn(planId) };
});

/** "S06637 DRR Life Saving ..." -> "DRR Life Saving ..." */
export function projectNameFromTag(tag: string, s0: string): string {
  return tag.replace(new RegExp("^\\s*" + s0 + "\\s*[-:]?\\s*", "i"), "").trim() || tag;
}

const P0_LINE_SPEC = {
  name: {},
  product_qty: {},
  price_unit: {},
  analytic_distribution: {},
  distribution_analytic_account_ids: { fields: { name: {} } },
  product_id: NAMED,
  order_id: { fields: { name: {}, state: {}, origin: {}, currency_rate: {}, partner_id: NAMED } },
  invoice_lines: { fields: { quantity: {}, balance: {}, move_type: {}, parent_state: {} } },
};

/** What was billed on a P0 line: posted vendor bills less refunds. `balance` already carries a refund's sign. */
function billedOn(billLines) {
  let qty = 0;
  let pesos = 0;
  for (const b of billLines) {
    if (b.parent_state !== "posted" || !["in_invoice", "in_refund"].includes(b.move_type)) continue;
    qty += (b.move_type === "in_refund" ? -1 : 1) * Number(b.quantity || 0);
    pesos += Number(b.balance || 0);
  }
  return { qty, pesos };
}

/** `column` is the analytic line's Projects column (x_plan5_id today), looked up by the caller. */
async function readExpenses(tagIds: number[], column: string | null) {
  if (!column) throw new Error("Odoo has no analytic column for the Projects plan.");
  // One call (#1266): Odoo leaves out the lines that are not expenses (EXPENSE_DOMAIN),
  // and each account's code is the start of its label, so no further reads are needed.
  const analytic: Row[] = await callOdoo("account.analytic.line", "search_read", {
    domain: [[column, "in", tagIds], ...EXPENSE_DOMAIN],
    fields: ["id", "date", "name", "amount", "general_account_id"],
  });

  return analytic
    .map((a) => {
      const code = codeFromAccountLabel(labelOf(a.general_account_id));
      return {
        analyticLineId: a.id as number,
        date: a.date ? String(a.date) : null,
        description: String(a.name ?? ""),
        account: labelOf(a.general_account_id),
        accountCode: code,
        amount: costFromAnalyticAmount(Number(a.amount)),
        group: expenseGroup(code),
      };
    })
    .sort((x, y) => String(x.date).localeCompare(String(y.date)) || x.analyticLineId - y.analyticLineId);
}

export async function readOpexReport(
  args: { s0: string; handP0s: string[]; vatDivisor: number; timer?: StepTimer },
) {
  const { s0 } = args;
  const timed = (args.timer ?? createStepTimer()).time;
  const handNames = [...new Set(numbersOrNull(args.handP0s))];

  // Round 1: the S0's own price and its Project tags.
  const [sales, { tags, column }] = await timed("round1", () =>
    Promise.all([
      timed("r1.saleOrder", () =>
        callOdoo("sale.order", "search_read", { domain: [["name", "=", s0]], fields: ["amount_untaxed"], limit: 1 }) as Promise<Row[]>,
      ),
      timed("r1.projectTags", async () => {
        const plan = await projectsPlanOnce();
        return { tags: await findProjectTags(s0, plan.planId), column: plan.column };
      }),
    ]),
  );
  const odooContractPrice = sales.length ? Math.round(Number(sales[0].amount_untaxed) * args.vatDivisor * 100) / 100 : null;
  const tagIds = tags.map((t) => t.id);

  // Round 2: P0 lines that are tagged to the S0, or on a P0 whose Source Document
  // names it or that Finance added by hand; and the expenses.
  const reasons: unknown[][] = [["order_id.origin", "ilike", s0]];
  if (tagIds.length) reasons.push(["analytic_distribution", "in", tagIds]);
  if (handNames.length) reasons.push(["order_id.name", "in", handNames]);
  const [rows, expenses] = await timed("round2", () =>
    Promise.all([
      timed("r2.p0Lines", () =>
        readTree("purchase.order.line", {
          domain: [["display_type", "=", false], ...reasons.slice(1).map(() => "|"), ...reasons],
          specification: P0_LINE_SPEC,
        }),
      ),
      tagIds.length ? timed("r2.expenses", () => readExpenses(tagIds, column)) : Promise.resolve([]),
    ]),
  );

  const lines = rows
    .map((l) => {
      const po = l.order_id;
      const onReport = mentionsS0(po.origin, s0) || handNames.includes(po.name);
      const tagged = analyticIds(l.analytic_distribution).some((id) => tagIds.includes(id));
      // The ilike is a wide net: "S0663" also finds a P0 made for S06637.
      if (!onReport && !tagged) return null;
      const names = new Map<number, string>(l.distribution_analytic_account_ids.map((a) => [a.id, String(a.name ?? "")]));
      const billed = billedOn(l.invoice_lines);
      const read = readP0Line(
        {
          state: String(po.state ?? ""),
          shares: sharesFromDistribution(l.analytic_distribution, names),
          onReport,
          quantity: Number(l.product_qty || 0),
          priceUnit: Number(l.price_unit || 0),
          billedQty: billed.qty,
          billedPesos: billed.pesos,
          currencyRate: Number(po.currency_rate) || 1,
        },
        s0,
      );
      return {
        lineId: l.id as number,
        p0: String(po.name),
        supplier: linkedName(po.partner_id),
        p0State: String(po.state ?? ""),
        product: linkedName(l.product_id) || String(l.name || ""),
        quantity: Number(l.product_qty || 0),
        sharePercent: read.sharePercent,
        pesos: read.pesos,
        countedPesos: read.countedPesos,
        marks: read.marks,
      };
    })
    .filter((l) => l !== null)
    .sort((a, b) => a.p0.localeCompare(b.p0) || a.lineId - b.lineId);

  return {
    s0,
    tags,
    noProjectTag: tags.length === 0,
    projectName: tags.length ? projectNameFromTag(tags[0].name, s0) : null,
    odooContractPrice,
    saleOrderFound: sales.length > 0,
    lines,
    expenses,
  };
}

function numbersOrNull(names: string[]): string[] {
  return names.map((p) => normalizePoNumber(p)).filter((p): p is string => !!p);
}
