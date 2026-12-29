import { describe, expect, it } from "vitest";
import { buildCanvassGrid } from "./canvassGrid";
import { compareSuppliers } from "./canvassCompare";

const item = (id, quantity = 1, extra = {}) => ({ id, name: `Line ${id}`, quantity, unit: "pc", ...extra });
const supplier = (id, extra = {}) => ({ id, supplier_name: `Supplier ${id}`, currency: "PHP", ...extra });
const quote = (supplierId, itemId, price, extra = {}) => ({
  supplier_id: supplierId,
  item_id: itemId,
  unit_price: price,
  php_figure: price,
  ...extra,
});

function compare({ items = [item("1")], suppliers = [supplier("a"), supplier("b")], quotes = [], canReadMoney = true } = {}) {
  return compareSuppliers(buildCanvassGrid({ items, canvass: { canReadMoney, suppliers, quotes } }), "a", "b");
}
const fieldOf = (line, key) => line.fields.find((f) => f.key === key);
const termOf = (result, key) => result.terms.find((t) => t.key === key);

describe("compareSuppliers", () => {
  it("says which fields differ on a line, ignoring case and spacing", () => {
    const [line] = compare({
      quotes: [
        quote("a", "1", 100, { brand: "Redleaf", description: "Folding  chair" }),
        quote("b", "1", 100, { brand: "Bluestone", description: "folding chair" }),
      ],
    }).lines;
    expect(line.differs).toBe(true);
    expect(line.fields.filter((f) => f.differs).map((f) => f.key)).toEqual(["brand"]);
  });

  it("does not take a blank for the same as a value, and two blanks do not differ", () => {
    const [line] = compare({ quotes: [quote("a", "1", 100, { brand: "Redleaf" }), quote("b", "1", null, { description: "" })] }).lines;
    expect(fieldOf(line, "brand").differs).toBe(true);
    expect(fieldOf(line, "price")).toMatchObject({ differs: true, better: null });
    expect(fieldOf(line, "description").differs).toBe(false);
  });

  it("compares different currencies at the Canvass's own rates", () => {
    const suppliers = [supplier("a"), supplier("b", { currency: "USD", comparison_rate: 50 })];
    const better = compare({ suppliers, quotes: [quote("a", "1", 120), quote("b", "1", 2, { php_figure: 100 })] });
    expect(fieldOf(better.lines[0], "price")).toMatchObject({ differs: true, better: 1 });
    expect(better.total).toMatchObject({ cheaper: 1, difference: 20 });

    const even = compare({ suppliers, quotes: [quote("a", "1", 100), quote("b", "1", 2, { php_figure: 100 })] });
    expect(even.lines[0].differs).toBe(false);
  });

  it("marks no better price when a rate is missing across currencies, and leaves the line out of the total", () => {
    const result = compare({
      suppliers: [supplier("a"), supplier("b", { currency: "USD" })],
      quotes: [quote("a", "1", 100), quote("b", "1", 2, { php_figure: null })],
    });
    expect(fieldOf(result.lines[0], "price")).toMatchObject({ differs: true, better: null });
    expect(result.total).toMatchObject({ lineCount: 0, leftOut: 1, difference: null, cheaper: null });
  });

  it("counts a line only one of them quoted as a difference, and totals only the lines both quoted", () => {
    const result = compare({
      items: [item("1", 3), item("2"), item("3")],
      quotes: [quote("a", "1", 10), quote("b", "1", 12), quote("a", "2", 999)],
    });
    expect(result.lines.map((l) => l.differs)).toEqual([true, true, false]);
    expect(result.total).toMatchObject({ lineCount: 1, only: [1, 0], difference: 6, cheaper: 0, sums: [30, 36] });
  });

  it("marks the shorter lead time only when both gave days", () => {
    const both = compare({ suppliers: [supplier("a", { lead_time_days: 14 }), supplier("b", { lead_time_days: 7 })] });
    expect(termOf(both, "leadTime")).toMatchObject({ differs: true, better: 1, values: ["14 days", "7 days"] });
    const one = compare({ suppliers: [supplier("a", { lead_time_days: 14 }), supplier("b")] });
    expect(termOf(one, "leadTime")).toMatchObject({ differs: true, better: null });
    expect(termOf(one, "qualityNote").differs).toBe(false);
    expect(termOf(one, "validUntil").differs).toBe(false);
  });

  it("has no price and no total for a reader who may not see money", () => {
    const result = compare({ canReadMoney: false, quotes: [quote("a", "1", 10), quote("b", "1", 12)] });
    expect(result.lines[0].fields.map((f) => f.key)).toEqual(["brand", "description"]);
    expect(result.lines[0].differs).toBe(false);
    expect(result.total).toMatchObject({ lineCount: 0, leftOut: 0, difference: null });
  });

  it("leaves a cancelled line out, and needs two different suppliers", () => {
    expect(compare({ items: [item("1", 1, { status: "cancelled" })] }).lines).toEqual([]);
    const grid = buildCanvassGrid({ items: [], canvass: { suppliers: [supplier("a")], quotes: [] } });
    expect(compareSuppliers(grid, "a", "b")).toBeNull();
    expect(compareSuppliers(grid, "a", "a")).toBeNull();
  });
});
