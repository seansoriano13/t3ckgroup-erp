import { describe, expect, it } from "vitest";
import { batches, canvassMessage, dateText, freeStockText, groupNeeded, matchesSearch, sortNeeded } from "./totalNeeded";

const row = (id, over = {}) => ({
  item_id: id,
  product_id: 1,
  product_name: "[HRN-01] Harness",
  unit: "pc",
  quantity: 1,
  needed_on: null,
  sor_reference: "S09001",
  project_title: "Rope Rescue",
  request_number: "PR_0001",
  ...over,
});

describe("groupNeeded", () => {
  it("adds up one product so the total equals its lines, earliest date first and undated last", () => {
    const [group] = groupNeeded([
      row("a", { quantity: 0.1 }),
      row("b", { quantity: 0.2, needed_on: "2027-03-01" }),
      row("c", { quantity: 3, needed_on: "2027-01-01" }),
    ]).products;
    expect(group.total).toBe(3.3);
    expect(group.lines.map((l) => l.item_id)).toEqual(["c", "b", "a"]);
    expect(group.earliest).toBe("2027-01-01");
  });

  it("never adds different units, and treats PC and pc as one", () => {
    const { products } = groupNeeded([row("a", { quantity: 2 }), row("b", { quantity: 3, unit: "PC " }), row("c", { quantity: 5, unit: "box" }), row("d", { unit: null })]);
    expect(products.map((g) => g.total)).toEqual([5, 5, 1]);
  });

  it("keeps each hand-typed item on its own, with its name as typed", () => {
    const typed = { product_id: null, product_name: "Bracket\nstainless" };
    const { products, byHand } = groupNeeded([row("a", typed), row("b", typed)]);
    expect(products).toEqual([]);
    expect(byHand.map((g) => [g.name, g.lines.length])).toEqual([["Bracket\nstainless", 1], ["Bracket\nstainless", 1]]);
  });

  it("names a product by what most lines call it, first line only", () => {
    const [group] = groupNeeded([row("a", { product_name: "Harness\nfor the client's drawing" }), row("b", { product_name: "Harness" }), row("c", { product_name: "Full harness" })]).products;
    expect(group.name).toBe("Harness");
  });
});

describe("sort and search", () => {
  const { products } = groupNeeded([
    row("a", { product_id: 1, product_name: "Anchor", quantity: 9 }),
    row("b", { product_id: 2, product_name: "Rope", quantity: 2, needed_on: "2027-01-01" }),
  ]);
  it("sorts by earliest date or biggest total", () => {
    expect(sortNeeded(products, "earliest").map((g) => g.name)).toEqual(["Rope", "Anchor"]);
    expect(sortNeeded(products, "biggest").map((g) => g.name)).toEqual(["Anchor", "Rope"]);
  });
  it("finds a product by its name, SOR or project", () => {
    expect(products.filter((g) => matchesSearch(g, "rope"))).toHaveLength(2);
    expect(products.filter((g) => matchesSearch(g, "anch"))).toHaveLength(1);
    expect(products.filter((g) => matchesSearch(g, "s09001"))).toHaveLength(2);
  });
});

describe("canvassMessage", () => {
  it("has the product, code, total and unit, and nothing about who it is for", () => {
    const [group] = groupNeeded([row("a", { quantity: 1200, request_title: "Stock room" }), row("b", { quantity: 3 })]).products;
    const text = canvassMessage(group);
    expect(text).toBe("Good day. Please send us your price for:\nHarness\nCode: HRN-01\nQuantity: 1,203 pc\nThank you.");
    for (const secret of ["S09001", "Rope Rescue", "PR_0001", "Stock room"]) expect(text).not.toContain(secret);
  });
  it("copies a hand-typed name as typed, with no code line", () => {
    const [group] = groupNeeded([row("a", { product_id: null, product_name: "[blue] bracket", unit: null, quantity: 4 })]).byHand;
    expect(canvassMessage(group)).toBe("Good day. Please send us your price for:\n[blue] bracket\nQuantity: 4\nThank you.");
  });
});

describe("words", () => {
  it("says which date a line has", () => {
    expect(dateText({ needed_on: "2027-03-01", date_kind: "needed_by" })).toBe("Needed by Mar 1, 2027");
    expect(dateText({ needed_on: "2027-03-01", date_kind: "deadline" })).toBe("Deadline Mar 1, 2027");
    expect(dateText({ needed_on: null })).toBe("No date");
  });
  it("gives free stock with the Manila time it was read", () => {
    const at = new Date("2027-01-05T06:15:00Z");
    expect(freeStockText({ free: 4, type: "product", at })).toMatch(/^Free stock 4, read 2:15\sPM$/);
    expect(freeStockText({ free: 0, type: "service", at })).toMatch(/^Not a stock item, read/);
    expect(freeStockText({ failed: true })).toBe("Could not read free stock");
    expect(freeStockText(undefined)).toBe("Free stock not read");
  });
  it("splits ids into batches", () => {
    expect(batches([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});
