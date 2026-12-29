// Reads one Odoo purchase order the way an IPAS stores it (#730 moved this out of
// odoo-po-ipas so odoo-po-verify raises an IPAS from the very same read).
//
// What the IPAS stores is this answer, so the shape is `ipas.odoo_copy`'s shape:
// { po, supplier, lines, receipts, bills }. The PO is matched by EXACT name only.
// "Could not check" (not configured, Odoo down, any thrown error) is the verdict
// `unavailable` and never `not_found`.

import {
  callOdoo,
  CUSTOMER_SPEC,
  customerFrom,
  findOrderTree,
  isConfigured,
  linkedId,
  linkedName,
  NAMED,
  normalizePoNumber,
} from "./odoo.ts";
import { onceUntilFailure } from "./onceUntilFailure.ts";
import { analyticIds } from "./projectTagMath.ts";

// The product's Brand. A Studio selection field on product.template, readable
// through product.product (related, not stored). Read from the live instance
// with `fields_get` on 2026-10-13: x_studio_brand, type "selection", string
// "Brand". If Odoo ever renames it, Brand comes back null and the IPAS still
// raises; the error is logged.
const BRAND_FIELD = "x_studio_brand";

type Row = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type PoTree = any;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** An Odoo datetime ("YYYY-MM-DD HH:MM:SS", UTC) as its Manila day, or null. */
const manilaDayOfOdoo = (value: unknown) => {
  const at = new Date(`${text(value).replace(" ", "T")}Z`);
  return text(value) && !Number.isNaN(at.getTime())
    ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(at)
    : null;
};

/** One purchase.order with everything an IPAS stores and everything an attach needs, in one read. */
const poSpec = (withBrand: boolean) => ({
  name: {},
  state: {},
  origin: {},
  partner_ref: {},
  date_order: {},
  date_planned: {},
  receipt_status: {},
  // The PO's own money (#596): before tax, the tax, and the total Odoo states.
  amount_untaxed: {},
  amount_tax: {},
  amount_total: {},
  company_id: NAMED,
  currency_id: NAMED,
  partner_id: { fields: { display_name: {}, ...CUSTOMER_SPEC.fields } },
  picking_ids: { fields: { state: {}, picking_type_code: {} } },
  invoice_ids: { fields: { state: {}, move_type: {} } },
  order_line: {
    order: "sequence asc, id asc",
    fields: {
      display_type: {},
      name: {},
      product_qty: {},
      qty_received: {},
      price_unit: {},
      price_subtotal: {},
      date_planned: {},
      analytic_distribution: {},
      product_id: { fields: { display_name: {}, ...(withBrand ? { [BRAND_FIELD]: {} } : {}) } },
      product_uom_id: NAMED,
      tax_ids: { fields: { name: {} } },
      distribution_analytic_account_ids: { fields: { name: {} } },
    },
  },
});

/** Reads one P0 by number, or null when Odoo has none. Throws when Odoo does not answer. */
export async function fetchPo(ref: string, { fuzzy = false } = {}): Promise<PoTree | null> {
  try {
    return await findOrderTree("purchase.order", ref, poSpec(true), { fuzzy });
  } catch (err) {
    // Brand is a field we added in Studio. If it is ever renamed, the P0 still reads, without it.
    if (!(err instanceof Error) || !err.message.includes(BRAND_FIELD)) throw err;
    console.error("odoo-po-ipas: Brand could not be read:", err);
    return await findOrderTree("purchase.order", ref, poSpec(false), { fuzzy });
  }
}

/** Brand key -> the label Odoo shows. Asked once per warm function. */
const brandLabels = onceUntilFailure(async () => {
  const meta = await callOdoo("product.template", "fields_get", {
    allfields: [BRAND_FIELD],
    attributes: ["selection"],
  });
  return new Map<string, string>((meta?.[BRAND_FIELD]?.selection as [string, string][]) || []);
});

function linesFrom(order: PoTree, brands: Map<string, string>) {
  // Section and note rows are layout, not items.
  return order.order_line.filter((l) => !l.display_type).map((l) => {
    const analytics = new Map(l.distribution_analytic_account_ids.map((a) => [a.id, a.name]));
    const brand = l.product_id && l.product_id[BRAND_FIELD];
    return {
      // purchase.order.line id — what a Requested Item picks (#312).
      line_id: l.id as number,
      product_id: linkedId(l.product_id),
      name: text(l.name) || linkedName(l.product_id),
      quantity: Number(l.product_qty) || 0,
      // What Odoo's receipts have brought in so far (#726): read on every refresh.
      received: Number(l.qty_received) || 0,
      unit: linkedName(l.product_uom_id),
      // Before VAT and withholding: the figure Landed Cost starts from.
      price_unit: Number(l.price_unit) || 0,
      price_subtotal: Number(l.price_subtotal) || 0,
      taxes: l.tax_ids.map((t) => t.name).filter(Boolean),
      analytic: analyticIds(l.analytic_distribution)
        .map((id) => analytics.get(id))
        .filter(Boolean),
      brand: brand ? brands.get(brand) || brand : null,
    };
  });
}

/** Done and total receipts: the PO's incoming pickings that aren't cancelled. */
function receiptsFrom(order: PoTree) {
  const receipts = order.picking_ids.filter((p) => p.picking_type_code === "incoming" && p.state !== "cancel");
  return {
    // pending | partial | full, or null for a PO with no receipts (services).
    status: typeof order.receipt_status === "string" ? order.receipt_status : null,
    done: receipts.filter((p) => p.state === "done").length,
    total: receipts.length,
  };
}

/**
 * Vendor bills that aren't cancelled, drafts included. `invoice_ids` also holds
 * credit notes and cancelled moves, so each is judged by its type and state.
 */
function billsFrom(order: PoTree) {
  const bills = order.invoice_ids.filter((m) => m.move_type === "in_invoice" && m.state !== "cancel");
  return { count: bills.length, draft: bills.filter((m) => m.state === "draft").length };
}

/** The copy an IPAS stores (`ipas.odoo_copy`), from a P0 read with fetchPo. */
export async function ipasCopyFrom(order: PoTree): Promise<Row> {
  let brands = new Map<string, string>();
  if (order.order_line.some((l) => l.product_id && l.product_id[BRAND_FIELD])) {
    try {
      brands = await brandLabels();
    } catch (err) {
      console.error("odoo-po-ipas: Brand labels could not be read:", err);
    }
  }
  const supplier = customerFrom(order.partner_id);
  return {
    po: {
      id: order.id,
      name: order.name,
      state: order.state,
      company: linkedName(order.company_id),
      company_id: linkedId(order.company_id),
      currency: linkedName(order.currency_id),
      origin: text(order.origin) || null,
      partner_ref: text(order.partner_ref) || null,
      // The day the order was placed (#1996), for "took n days". An RFQ's date is its deadline, so none.
      ordered_on: ["purchase", "done"].includes(order.state) ? manilaDayOfOdoo(order.date_order) : null,
      // Odoo's planned receipt day (#2004), offered when asking for the expected day.
      date_planned: manilaDayOfOdoo(order.date_planned),
      // Stored on the copy so the IPAS can compare it with the P.I/QT Amount
      // (#596). Copies stored before this have none and fall back to the
      // sum of their line subtotals, marked as before tax.
      amount_untaxed: Number(order.amount_untaxed) || 0,
      amount_tax: Number(order.amount_tax) || 0,
      amount_total: Number(order.amount_total) || 0,
    },
    supplier: {
      id: supplier.company_id,
      name: supplier.company || linkedName(order.partner_id),
      contact: supplier.contact || null,
    },
    lines: linesFrom(order, brands),
    receipts: receiptsFrom(order),
    bills: billsFrom(order),
  };
}

export type Answer =
  | { verdict: "found"; copy: Row }
  | { verdict: "not_found"; message: string }
  | { verdict: "unavailable"; message: string };

/** Asks Odoo for one PO. Never throws: every outcome is a verdict. */
export async function readPo(poNumber: unknown): Promise<Answer> {
  if (!isConfigured()) {
    // Not an outage — the integration was never wired up. "Could not check",
    // never "not found".
    return { verdict: "unavailable", message: "Odoo integration is not configured on the server." };
  }

  const ref = normalizePoNumber(poNumber);
  if (!ref) {
    return {
      verdict: "not_found",
      message: 'Enter a valid PO Number — "P" followed by digits, e.g. P01234.',
    };
  }

  try {
    // Exact name only: an IPAS must never be raised against a different PO than the one typed.
    const order = await fetchPo(ref);
    if (!order) {
      return { verdict: "not_found", message: `Odoo has no purchase order named "${ref}".` };
    }
    return { verdict: "found", copy: await ipasCopyFrom(order) };
  } catch (err) {
    console.error("odoo-po-ipas error:", err);
    // "Could not check" must never collapse into "not found": the IPAS shows
    // the two differently.
    return { verdict: "unavailable", message: err instanceof Error ? err.message : "Odoo lookup failed." };
  }
}
