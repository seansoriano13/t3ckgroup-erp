// Pure and runtime-agnostic: imported by the edge function (Deno) and by the
// frontend test runner. No Deno/Node/browser imports here.
//
// Which products are on a Retail Order (#1988): what to ask Odoo for, which of
// an order's lines are products, and which stored order each Odoo order is.

/** What `readTree("sale.order", …)` needs to give the product lines of each order. */
export const RETAIL_LINES_SPEC = {
  name: {},
  order_line: {
    order: "sequence asc, id asc",
    fields: {
      display_type: {},
      name: {},
      product_uom_qty: {},
      price_unit: {},
      product_id: { fields: { display_name: {}, type: {} } },
    },
  },
};

export interface OrderToRead {
  id: string;
  odoo_so_id: number | null;
  odoo_so_number: string;
}

export interface ProductLine {
  odoo_line_id: number;
  odoo_product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
}

/**
 * The product lines among an order's lines. Left out: sections and notes, lines
 * with no product, services (shipping, fees, discounts) and lines with no quantity.
 */
export function productLines(lines: any[]): ProductLine[] {
  return (lines ?? [])
    .filter((l) => !l.display_type && l.product_id && l.product_id.type !== "service" && l.product_uom_qty > 0)
    .map((l) => ({
      odoo_line_id: l.id,
      odoo_product_id: l.product_id.id,
      product_name: l.product_id.display_name || l.name || "",
      quantity: l.product_uom_qty,
      unit_price: l.price_unit || 0,
    }));
}

/** The Odoo search for these stored orders: by Odoo id, or by number where no id is stored. */
export function ordersDomain(orders: OrderToRead[]): unknown[] {
  const ids = orders.flatMap((o) => (o.odoo_so_id != null ? [o.odoo_so_id] : []));
  const names = orders.filter((o) => o.odoo_so_id == null).map((o) => o.odoo_so_number);
  return ["|", ["id", "in", ids], ["name", "in", names]];
}

/**
 * Each stored order with its product lines as Odoo has them now. `lines` is null
 * when Odoo did not return the order, and [] when it has no product on it.
 */
export function matchOrders(orders: OrderToRead[], found: any[]): { id: string; lines: ProductLine[] | null }[] {
  const byId = new Map(found.map((so) => [so.id, so]));
  const byName = new Map(found.map((so) => [so.name, so]));
  return orders.map((order) => {
    const so = order.odoo_so_id != null ? byId.get(order.odoo_so_id) : byName.get(order.odoo_so_number);
    return { id: order.id, lines: so ? productLines(so.order_line) : null };
  });
}

/**
 * Saves each order by itself, so one that fails does not stop the rest, nor hold them up again on the next run:
 * the failed one is put off with `postpone`. Returns the ids that failed.
 */
export async function saveEach<T extends { id: string }>(
  orders: T[],
  save: (order: T) => Promise<void>,
  postpone: (order: T) => Promise<void>,
): Promise<string[]> {
  const failed: string[] = [];
  for (const order of orders) {
    try {
      await save(order);
    } catch (error) {
      console.error(`Products of Retail Order ${order.id} were not saved:`, error);
      failed.push(order.id);
      try {
        await postpone(order);
      } catch (again) {
        console.error(`Retail Order ${order.id} could not be put off:`, again);
      }
    }
  }
  return failed;
}
