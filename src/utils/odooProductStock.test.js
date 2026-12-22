import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Odoo 18+ has no "product" type: a stock-tracked item comes back as "consu" with
// is_storable set. The stock snapshot keeps calling it "product", the word the app
// and the database use for "tracked". odoo.ts reads Deno.env when it loads.

let odoo;
let replies;

function stubOdoo() {
  vi.stubGlobal("Deno", { env: { get: (k) => ({ ODOO_URL: "https://odoo.test", ODOO_DB: "db" })[k] } });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(replies.shift())));
}

beforeAll(async () => {
  stubOdoo();
  odoo = await import("../../supabase/functions/_shared/odoo.ts");
});

beforeEach(() => stubOdoo());

describe("fetchProductStock product type", () => {
  it("calls a storable item 'product' and leaves the rest as Odoo says", async () => {
    replies = [
      [
        { id: 1, type: "consu", is_storable: true, free_qty: 3, qty_available: 4, virtual_available: 5 },
        { id: 2, type: "consu", is_storable: false, free_qty: 0, qty_available: 0, virtual_available: 0 },
        { id: 3, type: "service", is_storable: false, free_qty: 0, qty_available: 0, virtual_available: 0 },
      ],
      [], // stock.quant
      [], // stock.move
    ];

    const { products } = await odoo.fetchProductStock([1, 2, 3]);

    expect(products[1]).toMatchObject({ type: "product", free: 3, onHand: 4, forecast: 5 });
    expect(products[2].type).toBe("consu");
    expect(products[3].type).toBe("service");
  });
});

describe("fetchProductStock per warehouse", () => {
  const A = [1, "Main"];
  const B = [2, "Annex"];
  const move = (qty, over) => ({
    product_id: [9, "Widget"],
    "location_id.warehouse_id": false,
    location_final_id: false,
    "location_final_id.warehouse_id": false,
    "location_dest_id.warehouse_id": false,
    "product_qty:sum": qty,
    ...over,
  });
  const read = (quants, moves) => {
    replies = [[{ id: 9, type: "consu", is_storable: true, free_qty: 7, qty_available: 10, virtual_available: 12 }], quants, moves];
    return odoo.fetchProductStock([9]);
  };
  const quant = (warehouse, quantity, reserved) => ({
    product_id: [9, "Widget"],
    "location_id.warehouse_id": warehouse,
    "quantity:sum": quantity,
    "reserved_quantity:sum": reserved,
  });

  it("gives each warehouse its own figures, not the total of all", async () => {
    const { warehouses, products } = await read(
      [quant(B, 4, 1), quant(A, 6, 2)],
      [move(5, { "location_dest_id.warehouse_id": A }), move(3, { "location_id.warehouse_id": B })],
    );
    expect(warehouses).toEqual([{ id: 1, name: "Main" }, { id: 2, name: "Annex" }]);
    expect(products[9].byWarehouse).toEqual({
      1: { free: 4, onHand: 6, forecast: 11 },
      2: { free: 3, onHand: 4, forecast: 1 },
    });
  });

  it("counts a move by its final location, and a move inside one warehouse not at all", async () => {
    const { products } = await read(
      [quant(A, 6, 0)],
      [
        move(2, { "location_id.warehouse_id": A, location_final_id: [50, "Customer"], "location_dest_id.warehouse_id": A }),
        move(9, { "location_id.warehouse_id": A, "location_dest_id.warehouse_id": A }),
      ],
    );
    expect(products[9].byWarehouse[1].forecast).toBe(4);
  });
});
