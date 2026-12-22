import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// readOpexReport against a fake Odoo (#1266). Made-up figures only.
// odoo.ts reads its settings from Deno.env when it loads, so Deno is stubbed first.

let readOpexReport;
let calls = [];

const p0Line = (id, p0, over = {}) => ({
  id,
  name: "Widget",
  product_id: { id: 1, display_name: "Widget" },
  product_qty: 2,
  price_unit: 100,
  analytic_distribution: { 100: 100 },
  distribution_analytic_account_ids: [{ id: 100, name: "S00001 Alpha Project" }],
  order_id: { id: 10, name: p0, state: "purchase", origin: "S00001", currency_rate: 1, partner_id: { id: 3, display_name: "Supplier A" } },
  invoice_lines: [
    { id: 1, quantity: 2, balance: 200, move_type: "in_invoice", parent_state: "posted" },
    { id: 2, quantity: 9, balance: 900, move_type: "in_invoice", parent_state: "draft" },
  ],
  ...over,
});
let p0Lines;

function fakeOdoo(key) {
  switch (key) {
    case "account.analytic.plan/search_read":
      return [{ id: 5 }];
    case "sale.order/search_read":
      return [{ id: 1, amount_untaxed: 1000 }];
    case "account.analytic.line/fields_get":
      return { x_plan5_id: {}, account_id: {} };
    case "account.analytic.account/search_read":
      return [{ id: 100, name: "S00001 Alpha Project" }];
    case "purchase.order.line/web_search_read":
      return { length: p0Lines.length, records: p0Lines };
    case "account.analytic.line/search_read":
      return [{ id: 300, date: "2026-11-01", name: "Fuel", amount: -500, general_account_id: [7, "6100 Fuel"] }];
    default:
      throw new Error(`fake Odoo has no answer for ${key}`);
  }
}

// The test config undoes stubs before each test, so they are set in beforeEach.
function stubOdoo() {
  p0Lines = [p0Line(200, "P00010")];
  vi.stubGlobal("Deno", { env: { get: (k) => ({ ODOO_URL: "https://odoo.test", ODOO_DB: "db" })[k] } });
  vi.stubGlobal("fetch", async (url, init) => {
    const key = url.split("/json/2/")[1];
    calls.push({ key, params: JSON.parse(init.body) });
    return new Response(JSON.stringify(fakeOdoo(key)));
  });
}

beforeAll(async () => {
  stubOdoo();
  ({ readOpexReport } = await import("../../supabase/functions/_shared/odooOpexRead.ts"));
});

beforeEach(() => stubOdoo());

describe("readOpexReport", () => {
  it("asks Odoo for the Projects plan and its column only once per warm function", async () => {
    await readOpexReport({ s0: "S00001", handP0s: [], vatDivisor: 1.12 });
    calls = [];
    await readOpexReport({ s0: "S00001", handP0s: [], vatDivisor: 1.12 });

    // Only the four reads of a warm report: no plan and no column again.
    expect(calls.map((c) => c.key).sort()).toEqual([
      "account.analytic.account/search_read",
      "account.analytic.line/search_read",
      "purchase.order.line/web_search_read",
      "sale.order/search_read",
    ]);
  });

  it("asks for tagged, Source Document and hand-added P0 lines in one read", async () => {
    calls = [];
    await readOpexReport({ s0: "S00001", handP0s: ["P00077"], vatDivisor: 1.12 });

    const { params } = calls.find((c) => c.key === "purchase.order.line/web_search_read");
    expect(params.domain).toEqual([
      ["display_type", "=", false],
      "|",
      "|",
      ["order_id.origin", "ilike", "S00001"],
      ["analytic_distribution", "in", [100]],
      ["order_id.name", "in", ["P00077"]],
    ]);
  });

  it("counts posted bills only, and leaves out a P0 that merely looks like this S0", async () => {
    const other = p0Line(201, "P00011", { analytic_distribution: false, distribution_analytic_account_ids: [] });
    other.order_id = { ...other.order_id, name: "P00011", origin: "S000012" };
    p0Lines.push(other);
    const report = await readOpexReport({ s0: "S00001", handP0s: [], vatDivisor: 1.12 });

    expect(report.lines.map((l) => [l.p0, l.pesos])).toEqual([["P00010", 200]]);
  });

  it("reads the P0 lines and the expenses of one S0", async () => {
    const report = await readOpexReport({ s0: "S00001", handP0s: [], vatDivisor: 1.12 });

    expect(report).toMatchObject({
      s0: "S00001",
      projectName: "Alpha Project",
      noProjectTag: false,
      saleOrderFound: true,
      odooContractPrice: 1120,
    });
    expect(report.lines).toEqual([expect.objectContaining({ lineId: 200, p0: "P00010", supplier: "Supplier A", sharePercent: 100 })]);
    expect(report.expenses).toEqual([
      expect.objectContaining({ analyticLineId: 300, amount: 500, accountCode: "6100", group: "operation_admin" }),
    ]);
  });
});
