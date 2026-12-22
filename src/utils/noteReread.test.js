import { describe, it, expect } from "vitest";
import {
  changedColumns,
  foldNoteFacts,
  keepKnownValues,
  needsNoteReread,
  notesMayHaveChanged,
  selectRereadOrders,
  selectTouchedOrders,
} from "../../supabase/functions/_shared/noteReread.ts";
import { incomeStatus } from "./retailReport";

const order = (overrides = {}) => ({
  odoo_so_number: "S1",
  odoo_so_id: 1,
  amount: 1000,
  order_income: 800,
  marketplace_fee: 100,
  ...overrides,
});

describe("needsNoteReread", () => {
  it("is false for an order whose income reads as OK", () => {
    expect(needsNoteReread(order())).toBe(false);
    // Income equal to the Order Amount is still OK, not Suspect.
    expect(needsNoteReread(order({ order_income: 1000, marketplace_fee: null }))).toBe(false);
  });

  it("is true for Missing Income: no Order Income at all", () => {
    expect(needsNoteReread(order({ order_income: null }))).toBe(true);
  });

  it("is true for Suspect Income: income above the Order Amount", () => {
    expect(needsNoteReread(order({ order_income: 1000.01 }))).toBe(true);
  });

  it("is true for Suspect Income: Marketplace Fee at least the Order Amount", () => {
    expect(needsNoteReread(order({ marketplace_fee: 1000 }))).toBe(true);
    expect(needsNoteReread(order({ marketplace_fee: 999.99 }))).toBe(false);
  });

  it("reads numeric strings the way PostgREST can hand them back", () => {
    expect(needsNoteReread(order({ amount: "1000", order_income: "1200" }))).toBe(true);
  });

  // The screen (src/utils/retailReport.js) and the sync both read the one rule in
  // supabase/functions/_shared/incomeStatus.ts; this pins that the sync re-reads
  // exactly the orders the screen shows as Missing or Suspect.
  it("agrees with the report's income status on every boundary", () => {
    const amounts = [0, 500, 1000];
    const incomes = [null, 0, 499.99, 500, 500.01, 999.99, 1000, 1000.01, 2000];
    const fees = [null, 0, 499.99, 500, 999.99, 1000, 1500];
    for (const amount of amounts) {
      for (const order_income of incomes) {
        for (const marketplace_fee of fees) {
          const o = order({ amount, order_income, marketplace_fee });
          expect(needsNoteReread(o), JSON.stringify(o)).toBe(incomeStatus(o) !== "ok");
        }
      }
    }
  });
});

describe("selectRereadOrders", () => {
  const stored = [
    order({ odoo_so_number: "S1", odoo_so_id: 1 }), // OK
    order({ odoo_so_number: "S2", odoo_so_id: 2, order_income: null }), // Missing
    order({ odoo_so_number: "S3", odoo_so_id: 3, order_income: 5000 }), // Suspect
    order({ odoo_so_number: "S4", odoo_so_id: 4, order_income: null }), // Missing
  ];
  const numbers = (rows) => rows.map((r) => r.odoo_so_number);

  it("picks the Missing and Suspect orders, and leaves the OK ones alone", () => {
    expect(numbers(selectRereadOrders(stored))).toEqual(["S2", "S3", "S4"]);
  });

  it("also picks an OK order whose notes were touched, so an edited note is caught", () => {
    expect(numbers(selectRereadOrders(stored, new Set([1])))).toEqual(["S1", "S2", "S3", "S4"]);
  });

  it("does not pick a touched id that is not stored", () => {
    expect(numbers(selectRereadOrders(stored, new Set([99])))).toEqual(["S2", "S3", "S4"]);
  });

  it("leaves out ids the caller is already reading, so no order is read twice", () => {
    expect(numbers(selectRereadOrders(stored, new Set([1]), new Set([1, 3])))).toEqual(["S2", "S4"]);
  });

  it("leaves out an order with no Odoo id: there is nothing to look it up by", () => {
    const rows = [order({ odoo_so_number: "S9", odoo_so_id: null, order_income: null }), ...stored];
    expect(numbers(selectRereadOrders(rows))).toEqual(["S2", "S3", "S4"]);
  });

  // #457: ~530 Missing/Suspect orders were re-read every 5 minutes, dead ones included.
  it("leaves out cancelled and draft orders: the report never counts them", () => {
    const rows = [
      order({ odoo_so_number: "C1", odoo_so_id: 11, order_income: null, odoo_state: "cancel" }),
      order({ odoo_so_number: "D1", odoo_so_id: 12, order_income: 5000, odoo_state: "draft" }),
      order({ odoo_so_number: "X1", odoo_so_id: 13, order_income: null, odoo_state: "sale" }),
      order({ odoo_so_number: "X2", odoo_so_id: 14, order_income: null, odoo_state: "done" }),
      order({ odoo_so_number: "X3", odoo_so_id: 15, order_income: null, odoo_state: "sent" }),
      order({ odoo_so_number: "X4", odoo_so_id: 16, order_income: null, odoo_state: null }),
    ];
    expect(numbers(selectRereadOrders(rows))).toEqual(["X1", "X2", "X3", "X4"]);
  });

  it("leaves out a touched cancelled order too", () => {
    const rows = [order({ odoo_so_number: "C1", odoo_so_id: 11, odoo_state: "cancel" })];
    expect(selectRereadOrders(rows, new Set([11]))).toEqual([]);
  });
});

// The 5-minute run: only what could have changed is read.
describe("selectTouchedOrders", () => {
  const stored = [
    order({ odoo_so_number: "S1", odoo_so_id: 1 }),
    order({ odoo_so_number: "S2", odoo_so_id: 2, order_income: null }),
    order({ odoo_so_number: "S3", odoo_so_id: 3, odoo_state: "cancel" }),
  ];

  it("picks a touched order, and leaves a Missing one nobody touched to the nightly run", () => {
    expect(selectTouchedOrders(stored, new Set([1])).map((o) => o.odoo_so_number)).toEqual(["S1"]);
  });

  it("leaves out cancelled orders and those the caller is already reading", () => {
    expect(selectTouchedOrders(stored, new Set([1, 3]), new Set([1]))).toEqual([]);
  });
});

describe("notesMayHaveChanged", () => {
  it("is true for a new order, a changed order, and a touched note; false otherwise", () => {
    const row = { amount: 1000, odoo_state: "sale" };
    expect(notesMayHaveChanged(undefined, row, false)).toBe(true);
    expect(notesMayHaveChanged(row, { ...row, amount: 900 }, false)).toBe(true);
    expect(notesMayHaveChanged(row, { ...row }, true)).toBe(true);
    expect(notesMayHaveChanged(row, { ...row }, false)).toBe(false);
  });
});

describe("keepKnownValues", () => {
  const prior = {
    buyer_name: "Ana",
    marketplace_order_id: "ABC1",
    marketplace_fee: 50,
    order_income: 450,
  };
  const fact = (overrides = {}) => ({
    buyer: null,
    marketplaceOrderId: null,
    marketplaceFee: null,
    orderIncome: null,
    ...overrides,
  });

  it("keeps the stored value when the read finds nothing", () => {
    expect(keepKnownValues(prior, fact())).toEqual(prior);
    expect(keepKnownValues(prior, undefined)).toEqual(prior);
  });

  it("lets a newly read value overwrite the stored one, so a corrected note corrects the figure", () => {
    expect(keepKnownValues(prior, fact({ orderIncome: 400, marketplaceFee: 100 }))).toEqual({
      ...prior,
      marketplace_fee: 100,
      order_income: 400,
    });
  });

  it("treats a read zero as a value, not as nothing", () => {
    expect(keepKnownValues(prior, fact({ marketplaceFee: 0 })).marketplace_fee).toBe(0);
  });

  it("starts from nothing for an order not stored yet", () => {
    expect(keepKnownValues(undefined, fact({ buyer: "Ben", orderIncome: 90 }))).toEqual({
      buyer_name: "Ben",
      marketplace_order_id: null,
      marketplace_fee: null,
      order_income: 90,
    });
  });
});

describe("changedColumns", () => {
  const stored = {
    odoo_so_number: "S1",
    amount: 1000,
    ordered_at: "2026-09-02T03:04:05+00:00",
    order_income: 800,
    buyer_name: null,
  };

  it("is null when nothing differs, so the row is not written", () => {
    expect(changedColumns(stored, { ...stored })).toBeNull();
  });

  it("sees the same instant through a different timestamp spelling as unchanged", () => {
    expect(changedColumns(stored, { ...stored, ordered_at: "2026-09-02T03:04:05Z" })).toBeNull();
  });

  it("sees a numeric string and a number of equal value as unchanged", () => {
    expect(changedColumns(stored, { ...stored, amount: "1000.00" })).toBeNull();
  });

  it("returns only the columns that differ", () => {
    expect(changedColumns(stored, { ...stored, order_income: 750, buyer_name: "Ana" })).toEqual({
      order_income: 750,
      buyer_name: "Ana",
    });
  });

  it("sees null becoming a value, and 0 as different from null", () => {
    expect(changedColumns(stored, { ...stored, buyer_name: "" })).toEqual({ buyer_name: "" });
    expect(changedColumns({ ...stored, order_income: null }, { ...stored, order_income: 0 })).toEqual({
      order_income: 0,
    });
  });

  it("returns the whole row for an order not stored yet", () => {
    expect(changedColumns(undefined, stored)).toEqual(stored);
  });
});

// The seam the sync reads each note through (#456): an order's Marketplace Order
// ID and fee are kept whenever a note yields them, with or without an Order Income.
describe("foldNoteFacts", () => {
  const AMOUNT = 1000;
  const fold = (...notes) => notes.reduce((facts, note) => foldNoteFacts(facts, note, AMOUNT), undefined);

  it("keeps the Marketplace Order ID and fee from a note that has no Order Income", () => {
    expect(fold("ORDER ID: 2410ABC123\nFEE: 120.50")).toEqual({
      buyer: null,
      marketplaceOrderId: "2410ABC123",
      marketplaceFee: 120.5,
      orderIncome: null,
    });
  });

  it("keeps a lone Marketplace Order ID, with the fee and income left null", () => {
    expect(fold("ORDER ID: 2410ABC123")).toMatchObject({
      marketplaceOrderId: "2410ABC123",
      marketplaceFee: null,
      orderIncome: null,
    });
  });

  it("still reads all three from a full Income Note", () => {
    expect(fold("ORDER ID: 2410ABC123\nFEE: 100\nORDER INCOME: 900")).toMatchObject({
      marketplaceOrderId: "2410ABC123",
      marketplaceFee: 100,
      orderIncome: 900,
    });
  });

  it("reads the buyer from the first NAME found, and ignores a note with nothing in it", () => {
    expect(fold("NAME: Ana Cruz", "NAME: Someone Else")).toMatchObject({ buyer: "Ana Cruz" });
    expect(fold("just chatter")).toMatchObject({
      buyer: null,
      marketplaceOrderId: null,
      marketplaceFee: null,
      orderIncome: null,
    });
  });

  it("fills the ID from one note and the fee from another when neither has income", () => {
    expect(fold("ORDER ID: A1000001", "FEE: 30")).toMatchObject({ marketplaceOrderId: "A1000001", marketplaceFee: 30 });
  });

  it("keeps the first ID and the first fee across notes without income", () => {
    expect(fold("ORDER ID: A1000001\nFEE: 30", "ORDER ID: B2000002\nFEE: 99")).toMatchObject({
      marketplaceOrderId: "A1000001",
      marketplaceFee: 30,
    });
  });

  it("lets the first note that yields an Order Income supply the fee, over an earlier partial note", () => {
    expect(fold("ORDER ID: A1000001\nFEE: 30", "ORDER ID: B2000002\nFEE: 100\nORDER INCOME: 900")).toMatchObject({
      marketplaceOrderId: "B2000002",
      marketplaceFee: 100,
      orderIncome: 900,
    });
  });

  it("does not let an income note without a fee inherit another note's fee, so totals stay as before", () => {
    expect(fold("FEE: 30", "ORDER ID: B2000002\nORDER INCOME: 900")).toMatchObject({
      marketplaceOrderId: "B2000002",
      marketplaceFee: null,
      orderIncome: 900,
    });
  });

  it("keeps an earlier ID when the income note has none", () => {
    expect(fold("ORDER ID: A1000001", "FEE: 100\nORDER INCOME: 900")).toMatchObject({
      marketplaceOrderId: "A1000001",
      marketplaceFee: 100,
    });
  });

  it("ignores a later note once an income has been read", () => {
    expect(
      fold("ORDER ID: A1000001\nFEE: 100\nORDER INCOME: 900", "ORDER ID: B2000002\nFEE: 5\nORDER INCOME: 10"),
    ).toMatchObject({ marketplaceOrderId: "A1000001", marketplaceFee: 100, orderIncome: 900 });
  });

  it("ignores non-string note content", () => {
    expect(foldNoteFacts(undefined, false, AMOUNT)).toBeUndefined();
    expect(fold("ORDER ID: A1000001")).toMatchObject({ marketplaceOrderId: "A1000001" });
  });
});

describe("a re-read of a Missing order (#456)", () => {
  const missing = order({
    odoo_so_number: "S7",
    amount: 1000,
    order_income: null,
    marketplace_fee: null,
    marketplace_order_id: null,
    buyer_name: null,
  });
  const reread = (note) => {
    const fact = foldNoteFacts(undefined, note, 1000);
    return changedColumns(missing, { ...missing, ...keepKnownValues(missing, fact) });
  };

  it("backfills the ID and fee, and leaves income null, so the order stays Missing", () => {
    const changes = reread("ORDER ID: 2410ABC123\nFEE: 120.50");
    expect(changes).toEqual({ marketplace_order_id: "2410ABC123", marketplace_fee: 120.5 });
    expect(incomeStatus({ ...missing, ...changes })).toBe("missing");
  });

  it("writes nothing when the notes still hold no ID or fee", () => {
    expect(reread("no income note yet")).toBeNull();
  });
});
