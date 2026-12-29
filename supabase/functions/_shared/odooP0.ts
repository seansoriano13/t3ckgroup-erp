// Reads Odoo purchase orders (P0s) with their lines, in the shape
// ./p0Suggestions.ts ranks. One Odoo call, however many P0s.

import { CUSTOMER_SPEC, customerFrom, linkedId, linkedName, NAMED, readTree } from "./odoo.ts";
import type { OdooP0 } from "./p0Suggestions.ts";

const P0_SPEC = {
  name: {},
  state: {},
  origin: {},
  date_order: {},
  date_planned: {},
  partner_id: { fields: { display_name: {}, ...CUSTOMER_SPEC.fields } },
  currency_id: NAMED,
  order_line: {
    order: "sequence asc, id asc",
    fields: { name: {}, product_qty: {}, qty_received: {}, price_unit: {}, product_id: NAMED },
  },
};

export type OdooP0Row = OdooP0 & { id: number; supplier: string | null; supplier_id: number | null };

/** One purchase.order read with readTree, as the row the attach and sync rules use. */
// deno-lint-ignore no-explicit-any
export function p0RowFrom(o: any): OdooP0Row {
  return {
    id: o.id,
    name: String(o.name),
    state: String(o.state),
    origin: o.origin ? String(o.origin) : null,
    date_order: o.date_order ? String(o.date_order) : null,
    date_planned: o.date_planned ? String(o.date_planned).slice(0, 10) : null,
    supplier: linkedName(o.partner_id) || null,
    // The company, as an IPAS stores it, so the name can open the supplier's page (#1996).
    supplier_id: customerFrom(o.partner_id).company_id,
    // A currency's display name is its ISO code.
    currency: linkedName(o.currency_id) || null,
    lines: o.order_line.map((l) => ({
      id: l.id,
      product_id: linkedId(l.product_id),
      product_name: linkedName(l.product_id) || String(l.name || ""),
      quantity: Number(l.product_qty) || 0,
      received: Number(l.qty_received) || 0,
      price_unit: l.price_unit == null ? null : Number(l.price_unit),
    })),
  };
}

export async function readP0s(domain: unknown[], limit = 200): Promise<OdooP0Row[]> {
  const orders = await readTree("purchase.order", {
    domain,
    specification: P0_SPEC,
    order: "date_order desc, id desc",
    limit,
  });
  return orders.map(p0RowFrom);
}
