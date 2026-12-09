import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Odoo 18+ has no "product" type: a stock-tracked item comes back as "consu" with
// is_storable set. The stock snapshot keeps calling it "product", the word the app
// and the database use for "tracked". odoo.ts reads Deno.env when it loads.

let odoo;
let replies;

function stubOdoo() {
  vi.stubGlobal("Deno", { env: { get: (k) => ({ ODOO_URL: "https://odoo.test", ODOO_DB: "db" })[k] } });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: replies.shift() })));
}

beforeAll(async () => {
  stubOdoo();
  odoo = await import("../../supabase/functions/_shared/odoo.ts");
});

beforeEach(() => stubOdoo());

describe("fetchProductStock product type", () => {
  it("calls a storable item 'product' and leaves the rest as Odoo says", async () => {
    replies = [
      [], // stock.warehouse
      [
        { id: 1, type: "consu", is_storable: true, free_qty: 3, qty_available: 4, virtual_available: 5 },
        { id: 2, type: "consu", is_storable: false, free_qty: 0, qty_available: 0, virtual_available: 0 },
        { id: 3, type: "service", is_storable: false, free_qty: 0, qty_available: 0, virtual_available: 0 },
      ],
      [], // stock.quant
      [], // stock.move
    ];

    const { products } = await odoo.fetchProductStock(1, [1, 2, 3]);

    expect(products[1]).toMatchObject({ type: "product", free: 3, onHand: 4, forecast: 5 });
    expect(products[2].type).toBe("consu");
    expect(products[3].type).toBe("service");
  });
});
