import { describe, expect, it } from "vitest";
import { sorCommissionView, pesosIn } from "@/test/stubs/sorCommissionView";
import { levelSentence, levelsInWords, personSentence, pieceIn, shortNames, zoomLevels, zoomModel, zoomStart } from "./zoomModel";

const open = (viewer, options) => {
  const model = zoomModel(sorCommissionView(viewer, options), viewer);
  return { model, start: zoomStart(model) };
};
const department = (model, key) => model.departments.find((d) => d.key === key);
const piece = (model, name) => model.departments.flatMap((d) => d.pieces).find((p) => p.name === name);
const words = (model, id) => JSON.stringify(levelsInWords(zoomLevels(model, id)));
const names = (level) => level.pieces.map((p) => p.names[0]);

describe("the pieces", () => {
  it("make up each whole department: Sales roles, each holder, the fund and what nobody holds", () => {
    const { model } = open("full");
    expect(model.departments.map((d) => d.name)).toEqual(["Sales", "Operations", "Human Resources"]);
    for (const d of model.departments) expect(d.pieces.reduce((sum, p) => sum + p.percent, 0), d.name).toBeCloseTo(100);
    expect(department(model, "sales").pieces.map((p) => [p.name, p.label, p.percent, p.amount])).toEqual([
      ["Olga Cruz", "Deal Owner", 70, 7980], ["Petra Diaz", "Sales Director", 20, 2280], ["No one yet", "Sales roles", 10, 1140],
    ]);
    // Two holders share one position.
    expect(department(model, "operations").pieces.map((p) => [p.kind, p.name, p.percent, p.amount])).toEqual([
      ["fund", "Reserve fund", 20, 1995], ["person", "Kiko Santos", 15, 1496.25], ["person", "Lena Torres", 15, 1496.25], ["person", "Bruno Reyes", 50, 4987.5],
    ]);
    expect(department(model, "human_resources").pieces).toMatchObject([{ kind: "unfilled", label: "HR Lead", percent: 100, amount: 7125 }]);
  });

  it("have an amount only where the data has one", () => {
    expect(open("kiko").model.departments.flatMap((d) => d.pieces).filter((p) => p.seen).map((p) => p.name)).toEqual(["You"]);
    expect(open("bruno").model.departments.flatMap((d) => d.pieces).filter((p) => p.seen).map((p) => p.name)).toEqual(["Reserve fund", "Kiko Santos", "Lena Torres", "You"]);
    expect(open("noShare").model.departments.flatMap((d) => d.pieces).filter((p) => p.seen)).toEqual([]);
  });

  it("show the part of a department that has no position", () => {
    const view = sorCommissionView("full");
    view.split.departmentShares.find((d) => d.key === "human_resources").positions[0].allocationPercent = 60;
    view.split.departmentShares.find((d) => d.key === "human_resources").positions[0].amount = 4275;
    const model = zoomModel(view, "full");
    expect(department(model, "human_resources").pieces.map((p) => [p.kind, p.percent, p.amount])).toEqual([["unfilled", 60, 4275], ["rest", 40, 2850]]);
    expect(personSentence(model, department(model, "human_resources").pieces[1].id)).toEqual(["40% of Human Resources has no position yet.", "Its ₱2,850.00 stays with the company."]);
  });
});

describe("where it starts", () => {
  it("on the viewer, or on the pool for someone with no share", () => {
    const { model, start } = open("kiko");
    expect(start).toEqual({ id: piece(model, "You").id, step: 3 });
    expect(open("noShare").start.step).toBe(1);
    expect(open("full").start.step).toBe(1);
  });

  it("on the person whose page it is", () => {
    const { model } = open("full");
    expect(zoomStart(model, "lena")).toEqual({ id: piece(model, "Lena Torres").id, step: 3 });
  });

  it("on the bigger of someone's two shares", () => {
    const view = sorCommissionView("kiko");
    view.split.salesRoleShares.push({ role: "supporting_salesperson", percent: 10, employee: { id: "kiko", name: "Kiko Santos" }, amount: 3000, paid: 3000, cuts: [] });
    view.mine = { amount: 4496.25, paid: 4496.25, cuts: [] };
    const model = zoomModel(view, "kiko");
    const { id } = zoomStart(model);
    expect(personSentence(model, id)[1]).toBe("Packer. An estimate. Paid only if you are Regular when the release is approved. With your other share you would get ₱4,496.25 on this SOR.");
  });

  it("nowhere without a rate or a department", () => {
    expect(zoomModel({ ...sorCommissionView("kiko"), split: null }, "kiko")).toBeNull();
    const view = sorCommissionView("noShare");
    view.split.departmentShares = [];
    expect(zoomStart(zoomModel(view, "x"))).toBeNull();
  });
});

describe("the four levels", () => {
  it("run from the contract to the person, each piece to scale, with every amount in the full view", () => {
    const { model } = open("full");
    const levels = zoomLevels(model, piece(model, "Kiko Santos").id);
    expect(levels.map((l) => [l.title, l.amount, l.step])).toEqual([
      ["The contract", "₱1,100,000.00", undefined], ["The pool", "₱28,500.00", "3%"], ["Operations", "₱9,975.00", "35%"], ["Kiko Santos", "₱1,496.25", "15%"],
    ]);
    const [contract, pool, operations] = levels;
    expect(contract.pieces.map((p) => [p.names[0], p.figures[0]])).toEqual([
      ["VAT 10%", "₱100,000.00"], ["Withholding 5%", "₱50,000.00"], ["The pool", "₱28,500.00"], ["The company keeps the rest", "₱921,500.00"],
    ]);
    const bright = contract.pieces.find((p) => p.on);
    expect(bright.to - bright.from).toBeCloseTo(28500 / 1100000);
    expect(pool.pieces.find((p) => p.on)).toMatchObject({ id: "operations", from: 0.4, to: 0.75 });
    expect(operations.pieces.find((p) => p.on)).toMatchObject({ names: ["Kiko Santos", "Kiko"], from: 0.2, to: 0.35 });
    for (const level of levels) expect(level.pieces.at(-1).to).toBeCloseTo(1);
  });

  it("keep the contract's shape for everyone and its amounts for the full view", () => {
    const shape = (viewer) => {
      const { model, start } = open(viewer);
      return zoomLevels(model, start.id)[0].pieces.map((p) => [p.names[0], p.from, p.to]);
    };
    expect(shape("kiko")).toEqual(shape("full"));
    const { model, start } = open("kiko");
    expect(zoomLevels(model, start.id).map((l) => l.amount)).toEqual(["Amount hidden", "Amount hidden", "₱9,975.00", "₱1,496.25"]);
    expect([...new Set(pesosIn(words(model, start.id)))].sort()).toEqual(["₱1,496.25", "₱9,975.00"]);
    expect(pesosIn(words(open("noShare").model, open("noShare").start.id))).toEqual([]);
  });

  it("let only what the viewer may see be followed", () => {
    const { model, start } = open("kiko");
    const [, pool, operations] = zoomLevels(model, start.id);
    expect(pool.pieces.filter((p) => p.follow).map((p) => p.id)).toEqual(["operations"]);
    expect(pool.pieces.flatMap((p) => p.slices).filter((s) => s.follow).map((s) => s.name)).toEqual(["You"]);
    expect(names({ pieces: operations.pieces.filter((p) => p.follow) })).toEqual(["You"]);
    const nobody = open("noShare");
    expect(zoomLevels(nobody.model, nobody.start.id).flatMap((l) => l.pieces.flatMap((p) => [p, ...(p.slices ?? [])])).filter((p) => p.follow)).toEqual([]);
    // Into another department: its first person.
    const boss = open("full");
    expect(pieceIn(boss.model, "operations", boss.start.id)).toBe(piece(boss.model, "Reserve fund").id);
  });
});

describe("the cuts", () => {
  const cuts = { kiko: [{ key: "adjustment", percent: 20, amount: 299.25, reason: "Two late deliveries" }, { key: "not_regular", amount: 1197, reason: "Not a Regular employee when the release was approved" }] };

  it("follow what is paid, each with its reason", () => {
    const one = open("kiko", { settled: true, cuts: { kiko: cuts.kiko.slice(0, 1) } });
    const level = zoomLevels(one.model, one.start.id)[3];
    expect(level.pieces.map((p) => [p.names[0], p.figures[0], p.from, p.to])).toEqual([["Paid", "₱1,197.00", 0, 0.8], ["Adjustment 20%", "−₱299.25", 0.8, 1]]);
    expect(personSentence(one.model, one.start.id)).toEqual(["You are paid ₱1,197.00.", "Packer. Adjustment 20%: less ₱299.25. Two late deliveries."]);

    const both = open("kiko", { settled: true, cuts });
    expect(names(zoomLevels(both.model, both.start.id)[3])).toEqual(["Adjustment 20%", "Not Regular"]);
    expect(personSentence(both.model, both.start.id)[0]).toBe("You are paid ₱0.00.");
  });

  it("have shorter names for a narrow box, and the percentage where the amount does not fit", () => {
    const { model, start } = open("kiko", { settled: true, cuts: { kiko: [{ key: "negligence", percent: 20, amount: 299.25, reason: "Two crates fell" }, { key: "kpi", percent: 10, amount: 119.7, reason: "A score of 60" }] } });
    const [, negligence, kpi] = zoomLevels(model, start.id)[3].pieces;
    expect(negligence.names).toEqual(expect.arrayContaining(["Negligence", "Case"]));
    expect(kpi.names).toContain("KPI");
    expect(negligence.figures).toEqual(["−₱299.25", "20%"]);
  });

  it("of a co-worker leave the picture and the words exactly as they were", () => {
    const without = open("olga", { settled: true });
    const withCuts = open("olga", { settled: true, cuts });
    expect(zoomLevels(withCuts.model, withCuts.start.id)).toEqual(zoomLevels(without.model, without.start.id));
    const { model } = open("noShare", { settled: true, cuts });
    expect(personSentence(model, piece(model, "Kiko Santos").id)).toEqual(["Kiko Santos gets 15% of Operations.", "Packer. The amount shows only to them, their head and Management."]);
    expect(names(zoomLevels(model, piece(model, "Kiko Santos").id)[3])).toEqual(["Amount hidden"]);
  });

  it("are never called none on an estimate, which may hide one", () => {
    const draft = open("kiko");
    expect(personSentence(draft.model, draft.start.id)).toEqual(["You would get ₱1,496.25.", "Packer. An estimate. Paid only if you are Regular when the release is approved."]);
    const settled = open("kiko", { settled: true });
    expect(personSentence(settled.model, settled.start.id)).toEqual(["You are paid ₱1,496.25.", "Packer. Nothing was cut."]);
  });
});

describe("the words", () => {
  it("for the fund, an empty position and an SOR with no value yet", () => {
    const { model } = open("full");
    expect(personSentence(model, piece(model, "Reserve fund").id)).toEqual(["The fund keeps ₱1,995.00.", "A department's reserve fund is never paid to a person."]);
    expect(personSentence(model, department(model, "human_resources").pieces[0].id)).toEqual(["No one holds HR Lead yet.", "Its ₱7,125.00 stays with the company."]);
    const none = open("olga", { missing: ["contract_value"] });
    expect(personSentence(none.model, none.start.id)).toEqual(["You get 70% of Sales.", "Deal Owner. There is no amount until the SOR has a contract value."]);
    expect(zoomLevels(none.model, none.start.id).map((l) => l.amount)).toEqual(Array(4).fill("No value yet"));
    expect(pesosIn(words(none.model, none.start.id))).toEqual([]);
  });

  it("offer a tap only where there is something to tap", () => {
    const boss = open("full");
    expect(levelSentence(boss.model, boss.start.id, 1)).toEqual(["Sales gets 40% of the pool.", "Tap a department to look inside it."]);
    expect(levelSentence(boss.model, boss.start.id, 2)[1]).toBe("Tap a person to follow them.");
    const own = open("kiko");
    expect(levelSentence(own.model, own.start.id, 1)[1]).toBe("The others share the rest.");
    expect(levelSentence(own.model, own.start.id, 2)).toEqual(["You get 15% of Operations.", "Packer, before any cuts."]);
  });
});

it("shortens a department's name, longest first", () => {
  expect(shortNames("Finance & Accounting")).toEqual(["Finance & Accounting", "Finance", "F&A"]);
  expect(shortNames("Sales")).toEqual(["Sales"]);
});
