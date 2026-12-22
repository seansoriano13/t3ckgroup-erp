import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A typed order number is matched to Odoo's even without its leading zeroes, and never to
// another order whose number merely contains it (E1). odoo.ts reads Deno.env when it loads.

let odoo;
let asked;
let orders;

function stubOdoo() {
  vi.stubGlobal("Deno", { env: { get: (k) => ({ ODOO_URL: "https://odoo.test", ODOO_DB: "db" })[k] } });
  vi.stubGlobal("fetch", async (url, init) => {
    const { domain: [[field, operator, value]] } = JSON.parse(init.body);
    asked.push([operator, value]);
    // Odoo's ilike is "contains"; =ilike takes the pattern as it is.
    const pattern = operator === "ilike" ? `%${value}%` : value;
    const like = (name) => new RegExp(`^${pattern.replace(/%/g, ".*")}$`, "i").test(name);
    const result = orders.filter((o) => (operator === "=" ? o[field] === value : like(o.name)));
    return new Response(JSON.stringify(url.endsWith("/web_search_read") ? { length: result.length, records: result } : result));
  });
}

beforeAll(async () => {
  stubOdoo();
  odoo = await import("../../supabase/functions/_shared/odoo.ts");
});

// The test config undoes stubs before each test, so they are set again here.
beforeEach(() => {
  stubOdoo();
  asked = [];
  orders = [{ id: 1, name: "P12345" }, { id: 2, name: "P01234" }, { id: 3, name: "S01230" }, { id: 4, name: "S012345" }];
});

describe("isSameOrderNumber", () => {
  it("is the same letters and the same number once leading zeroes are dropped", () => {
    expect(odoo.isSameOrderNumber("P01234", "P1234")).toBe(true);
    expect(odoo.isSameOrderNumber("S01234", "s01234 ")).toBe(true);
    expect(odoo.isSameOrderNumber("P12345", "P1234")).toBe(false);
    expect(odoo.isSameOrderNumber("S01230", "S0123")).toBe(false);
    expect(odoo.isSameOrderNumber("S01234", "P01234")).toBe(false);
    expect(odoo.isSameOrderNumber(null, "P1")).toBe(false);
  });
});

describe("finding an order by a typed number", () => {
  it("finds P01234 from P1234, not P12345", async () => {
    const order = await odoo.findOrderTree("purchase.order", "P1234", { name: {} }, { fuzzy: true });
    expect(order).toEqual({ id: 2, name: "P01234" });
  });

  it("finds no P0 for a number Odoo doesn't have, even when another number contains it", async () => {
    expect(await odoo.findOrderTree("purchase.order", "P123", { name: {} }, { fuzzy: true })).toBeNull();
  });

  it("does not match without the zeroes unless asked to: an IPAS needs the exact P0", async () => {
    expect(await odoo.findOrderTree("purchase.order", "P1234", { name: {} })).toBeNull();
  });

  it("finds no quotation for S0123 when only S01230 and S012345 exist", async () => {
    expect(await odoo.findOrder("S0123")).toBeNull();
    expect(asked.at(-1)).toEqual(["=ilike", "S%123"]);
  });
});
