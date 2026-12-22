import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The copy an IPAS stores, and the attach facts, from one read of a P0. Made-up figures only.
// odoo.ts reads Deno.env when it loads, so Deno is stubbed first.

const BRAND = "x_studio_brand";
let ipas;
let p0;
let calls;
let answers;

const order = () => ({
  id: 10, name: "P00010", state: "purchase", origin: "S00001", partner_ref: false,
  date_order: "2026-11-01 01:00:00", date_planned: "2026-11-20 01:00:00", receipt_status: "partial",
  amount_untaxed: 200, amount_tax: 24, amount_total: 224,
  company_id: { id: 1, display_name: "Our Company" },
  currency_id: { id: 2, display_name: "USD" },
  partner_id: { id: 4, display_name: "Supplier A, Person", name: "Person", commercial_partner_id: { id: 3, name: "Supplier A" } },
  picking_ids: [
    { id: 1, state: "done", picking_type_code: "incoming" },
    { id: 2, state: "assigned", picking_type_code: "incoming" },
    { id: 3, state: "cancel", picking_type_code: "incoming" },
    { id: 4, state: "done", picking_type_code: "outgoing" },
  ],
  invoice_ids: [
    { id: 1, state: "draft", move_type: "in_invoice" },
    { id: 2, state: "cancel", move_type: "in_invoice" },
    { id: 3, state: "posted", move_type: "in_refund" },
  ],
  order_line: [
    { id: 20, display_type: "line_section", name: "Section" },
    {
      id: 21, display_type: false, name: "Widget, blue", product_qty: 2, qty_received: 1, price_unit: 100, price_subtotal: 200,
      date_planned: "2026-11-20 01:00:00", analytic_distribution: { "100,101": 100 },
      product_id: { id: 5, display_name: "Widget", [BRAND]: "acme" },
      product_uom_id: { id: 6, display_name: "Units" },
      tax_ids: [{ id: 7, name: "12%" }],
      distribution_analytic_account_ids: [{ id: 101, name: "Second" }, { id: 100, name: "First" }],
    },
  ],
});

function stubOdoo() {
  vi.stubGlobal("Deno", { env: { get: (k) => ({ ODOO_URL: "https://odoo.test", ODOO_DB: "db", ODOO_API_KEY: "k" })[k] } });
  vi.stubGlobal("fetch", async (url, init) => {
    const key = url.split("/json/2/")[1];
    const params = JSON.parse(init.body);
    calls.push(key);
    return answers[key](params);
  });
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

beforeAll(async () => {
  stubOdoo();
  ipas = await import("../../supabase/functions/_shared/odooIpasCopy.ts");
  p0 = await import("../../supabase/functions/_shared/odooP0.ts");
});

beforeEach(() => {
  calls = [];
  answers = {
    "purchase.order/web_search_read": () => json({ length: 1, records: [order()] }),
    "product.template/fields_get": () => json({ [BRAND]: { selection: [["acme", "Acme Tools"]] } }),
  };
  stubOdoo();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("readPo", () => {
  it("still gives the copy when the Brand field is gone from Odoo, without brands", async () => {
    answers["purchase.order/web_search_read"] = ({ specification }) => {
      if (BRAND in specification.order_line.fields.product_id.fields) return json({ message: `Invalid field '${BRAND}'` }, 500);
      const o = order();
      delete o.order_line[1].product_id[BRAND];
      return json({ length: 1, records: [o] });
    };
    const answer = await ipas.readPo("P00010");
    expect(answer.verdict).toBe("found");
    expect(answer.copy.lines[0].brand).toBeNull();
  });

  it("reads the whole copy", async () => {
    const { copy } = await ipas.readPo("P00010");
    expect(copy.po).toMatchObject({ name: "P00010", company: "Our Company", currency: "USD", partner_ref: null, amount_total: 224 });
    expect(copy.supplier).toEqual({ id: 3, name: "Supplier A", contact: "Person" });
    expect(copy.receipts).toEqual({ status: "partial", done: 1, total: 2 });
    expect(copy.bills).toEqual({ count: 1, draft: 1 });
    expect(copy.lines).toEqual([
      {
        line_id: 21, product_id: 5, name: "Widget, blue", quantity: 2, received: 1, unit: "Units", price_unit: 100,
        price_subtotal: 200, taxes: ["12%"], analytic: ["First", "Second"], brand: "Acme Tools",
      },
    ]);
  });

  it("is one call once the brand names are known", async () => {
    await ipas.readPo("P00010");
    calls = [];
    await ipas.readPo("P00010");
    expect(calls).toEqual(["purchase.order/web_search_read"]);
  });

  it("tells 'not found' from 'could not check'", async () => {
    answers["purchase.order/web_search_read"] = () => json({ length: 0, records: [] });
    expect((await ipas.readPo("P00099")).verdict).toBe("not_found");
    answers["purchase.order/web_search_read"] = () => new Response("<html>down</html>", { status: 502 });
    expect((await ipas.readPo("P00099")).verdict).toBe("unavailable");
  });
});

describe("the attach facts from the same read", () => {
  it("match what a P0 row carries, section rows aside", async () => {
    const row = p0.p0RowFrom(await ipas.fetchPo("P00010"));
    expect(row).toMatchObject({ id: 10, name: "P00010", supplier: "Supplier A, Person", currency: "USD", date_planned: "2026-11-20" });
    expect(row.lines.find((l) => l.id === 21)).toEqual({
      id: 21, product_id: 5, product_name: "Widget", quantity: 2, received: 1, price_unit: 100,
    });
  });
});
