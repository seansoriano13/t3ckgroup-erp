import { describe, expect, it } from "vitest";

import { IPAS_COMPUTATION_STATUS } from "@/constants/ipas";

import { journeyFor } from "./journey";

const digest = (over = {}) => ({
  s1: {}, s3: {}, s6: {}, s7: {}, s8: {},
  docs: { missingByPart: { purchasing: [], finance: [], costing: [], filing: [] } },
  money: {},
  costsComplete: false,
  ...over,
});
const ipasOf = (over = {}) => ({ number: "IPAS-1", source: "local", currency: "PHP", charges: [], payments: [], slips: [], ...over });
const run = ({ ipas = ipasOf(), dig = digest(), can = {} } = {}) =>
  journeyFor({ ipas, digest: dig, lists: {}, userId: "u1", can: { purchasing: false, change: false, record: false, pickLocation: false, ...can } });
const item = (journey, key) => journey.ready.find((entry) => entry.key === key);

describe("journeyFor: Direct delivery (#1158)", () => {
  it("drops the Item Location and Transmittal items, and Logistics never asks for them", () => {
    const journey = run({ ipas: ipasOf({ direct_delivery: true }) });
    expect(item(journey, "location")).toBeUndefined();
    expect(item(journey, "transmittal")).toBeUndefined();
    expect(item(journey, "logistics").line).not.toMatch(/Item Location|Transmittal/);
  });

  it("keeps both items while it is off", () => {
    const journey = run();
    expect(item(journey, "location")).toBeTruthy();
    expect(item(journey, "transmittal")).toBeTruthy();
  });
});

describe("journeyFor: Finance (#937)", () => {
  const missingProof = digest({ docs: { missingByPart: { purchasing: ["Proforma Invoice"], finance: ["Proof of payment of Oct 1, 2026"], costing: [], filing: [] } } });
  const foreign = ipasOf({ currency: "USD", payments: [{ forex_rate: null }] });

  it("gives payments, proof and the pesos taken from the bank to Finance, and the other files to Purchasing", () => {
    const journey = run({ ipas: foreign, dig: missingProof });
    for (const key of ["charges", "proof", "forex"]) expect(item(journey, key).who.names).toBe("Finance");
    expect(item(journey, "files").who.names).not.toBe("Finance");
  });

  it("says Your turn to Finance for proof and the rate, never for the other files", () => {
    const journey = run({ ipas: foreign, dig: missingProof, can: { record: true } });
    expect(item(journey, "proof").action).toBeTruthy();
    expect(item(journey, "forex").action).toBeTruthy();
    expect(item(journey, "files").action).toBeNull();
    expect(journey.mine.map((entry) => entry.key)).not.toContain("files");
    expect(journey.headline).toMatch(/^Your turn: /);
  });

  it("counts a payment with typed pesos and no stored rate as filled (#1278)", () => {
    const typed = ipasOf({ currency: "USD", payments: [{ amount: 640, forex_rate: null, php_debited: 36160 }] });
    const journey = run({ ipas: typed, dig: missingProof });
    expect(item(journey, "forex").done).toBe(true);
    expect(item(journey, "forex").label).toBe("Fill the Pesos taken from the bank");
    expect(item(journey, "forex").line).toBe("Every payment has its pesos.");
  });

  it("tells Finance who they are waiting on when nothing is theirs", () => {
    const journey = run({
      dig: digest({ docs: { missingByPart: { purchasing: ["Proforma Invoice"], finance: [], costing: [], filing: [] } } }),
      can: { record: true },
    });
    expect(journey.mine).toHaveLength(0);
    expect(journey.headline).toContain("Waiting on");
    expect(journey.headline).toContain("Attach the files");
  });

  it("lists the missing files and proofs one by one, and nothing once they are in", () => {
    const missing = digest({ docs: { missingByPart: { purchasing: ["Proforma Invoice", "Packing List"], finance: ["Proof of payment of Oct 1, 2026", "Proof of payment of Oct 1, 2026"], costing: [], filing: ["BL or Waybill"] } } });
    const journey = run({ dig: missing });
    expect(item(journey, "files")).toMatchObject({ line: "Still missing:", list: ["Proforma Invoice", "Packing List", "BL or Waybill"] });
    expect(item(journey, "proof")).toMatchObject({ line: "Still missing:", list: ["Proof of payment of Oct 1, 2026 (×2)"] });
    expect(item(run(), "files")).toMatchObject({ line: "Every required file is attached.", list: [] });
  });

  it("lets Purchasing attach the other files", () => {
    const journey = run({ dig: missingProof, can: { change: true, record: true } });
    expect(item(journey, "files").action).toMatchObject({ section: "documents" });
  });
});


const baseDigest = {
  docs: { missingByPart: {} },
  money: { landedText: "₱100.00", landedFigureText: "₱100.00" },
  costsComplete: false,
  landedUnavailable: false,
  s1: {},
  s3: {},
  s6: {},
  s7: {},
  s8: null,
};

const build = (charges, can = { change: true, record: true }) =>
  journeyFor({ ipas: { charges, slips: [], source: "local" }, digest: baseDigest, lists: {}, userId: "u1", can });
const landed = (journey) => journey.ready.find((item) => item.key === "landed");

describe("rail: Mark Landed Cost final", () => {
  it("is offered while a charge is not asked yet, and says it asks about them first (ADR 0063)", () => {
    const item = landed(build([{ amount_php: null }, {}, { amount_php: 5, attachment_url: "x" }]));

    expect(item.action).toMatchObject({ kind: "landed", status: IPAS_COMPUTATION_STATUS.LC_ODOO_DONE });
    expect(item.line).toMatch(/You are asked about the 2 charges not asked yet before it is marked\.$/);
  });

  it("sends the charges not asked yet to 2 · Payments, then a paid one with no file to 3 · Costs", () => {
    const charges = (rows) => build(rows).ready.find((entry) => entry.key === "charges");
    const waiting = charges([{ amount_php: null }]);
    expect(waiting.line).toBe("1 charge is not asked yet.");
    expect(waiting.action).toEqual({ kind: "show", section: "payments", label: "Go to 2 · Payments" });
    const ruled = journeyFor({
      ipas: { charges: [{ amount_php: 5 }], slips: [], source: "local", fileRules: { file_on_every_charge: true } },
      digest: baseDigest, lists: {}, userId: "u1", can: { record: true },
    }).ready.find((entry) => entry.key === "charges");
    expect(ruled.line).toBe("1 charge has no file.");
    expect(ruled.action).toMatchObject({ kind: "edit", section: "costs" });
  });

  it("corrects what is already paid in 3 · Costs: its proof and its pesos", () => {
    const journey = run({
      ipas: ipasOf({ currency: "USD", payments: [{ forex_rate: null }] }),
      dig: digest({ docs: { missingByPart: { purchasing: [], finance: ["Proof of payment of Oct 1, 2026"], costing: [], filing: [] } } }),
      can: { record: true },
    });
    expect(item(journey, "proof").action).toMatchObject({ kind: "edit", section: "costs" });
    expect(item(journey, "forex").action).toMatchObject({ kind: "edit", section: "costs" });
  });

  it("counts 0 as filled and offers the final button", () => {
    const item = landed(build([{ amount_php: 0, attachment_url: "x" }]));

    expect(item.action).toMatchObject({ kind: "landed", status: IPAS_COMPUTATION_STATUS.LC_ODOO_DONE });
  });
});

describe("rail: Approve and file after the Check (#921)", () => {
  const person = (id, name) => ({ employeeId: id, name });
  const signed = (id) => ({ signedBy: { id, name: id } });
  const file = (userId, checkerId) =>
    journeyFor({
      ipas: { charges: [], slips: [{ number: "T1" }], itemLocation: { label: "A" }, source: "local" },
      digest: {
        ...baseDigest,
        costsComplete: true,
        docs: { missingByPart: {} },
        s1: { approved: {} },
        s3: { approved: {} },
        s6: { approved: {} },
        s8: { approved: {} },
        s7: { received: signed(checkerId), noted: signed(checkerId), checked: signed(checkerId) },
      },
      lists: { s7_approved: [person("u1", "Ana"), person("u2", "Ben"), person("u3", "Cy")] },
      userId,
      can: {},
    }).sign.find((item) => item.key === "file");

  it("hides the button from the person who checked and names the others", () => {
    const item = file("u1", "u1");

    expect(item.action).toBeNull();
    expect(item.line).toContain("Checked by you, so someone else on the list files it.");
    expect(item.line).toContain("Ben and Cy");
    expect(item.line).not.toContain("Ana");
  });

  it("still offers the button to another filing approver", () => {
    expect(file("u2", "u1").action).toMatchObject({ kind: "file" });
  });
});

describe("rail: Filing's Compliance Requirements warning (#1257)", () => {
  const fileItem = (warning) =>
    journeyFor({
      ipas: { charges: [], slips: [], source: "local" },
      digest: { ...baseDigest, compliance: { warning } },
      lists: {},
      userId: "u1",
      can: {},
    }).sign.find((entry) => entry.key === "file");

  it("says an open kind beside Approve and file, and says nothing when none is open", () => {
    expect(fileItem("Compliance Requirements still open: DENR.").warning).toBe("Compliance Requirements still open: DENR.");
    expect(fileItem(null).warning).toBeNull();
  });
});

describe("journeyFor: Raise a Transmittal links (#1646)", () => {
  it("carries one link per slip, in number order, to its record window", () => {
    const slips = [{ id: "b", number: "TG03-0020" }, { id: "a", number: "TG03-0012" }];
    expect(item(run({ ipas: ipasOf({ slips }) }), "transmittal").links).toEqual([
      { key: "a", text: "TG03-0012", to: "/purchasing/transmittals/a" },
      { key: "b", text: "TG03-0020", to: "/purchasing/transmittals/b" },
    ]);
  });

  it("is plain text for a slip with no id, and empty with no slips", () => {
    expect(item(run({ ipas: ipasOf({ slips: [{ number: "TG03-0012" }] }) }), "transmittal").links).toEqual([
      { key: "TG03-0012", text: "TG03-0012", to: undefined },
    ]);
    expect(item(run(), "transmittal").links).toEqual([]);
  });
});

describe("rail: Mark Landed Cost final, with a Draft figure (#1643)", () => {
  const withDigest = (over) =>
    landed(journeyFor({ ipas: { charges: [], slips: [], source: "local" }, digest: { ...baseDigest, ...over }, lists: {}, userId: "u1", can: { change: true, record: true } }));
  const openAsks = { count: 2, counted: 2, leftOut: 0, supplier: 0, names: ["Freight", "Brokerage Fee"] };

  it("shows the draft figure and what it counts before it is marked", () => {
    const item = withDigest({ money: { landedText: "₱100.00 (Draft)", landedFigureText: "₱100.00", landedStatus: "provisional", landedOpenAsks: openAsks } });
    expect(item.line).toBe("Now ₱100.00 (Draft). Check 3 · Costs, then mark it final. It counts the open asks at the amount asked (Freight, Brokerage Fee).");
    expect(item.action).toMatchObject({ kind: "landed" });
  });

  it("says the figure stays a Draft until the named asks are paid once it is marked", () => {
    const item = withDigest({ costsComplete: true, money: { landedFigureText: "₱100.00", landedStatus: "provisional", landedOpenAsks: openAsks } });
    expect(item.done).toBe(true);
    expect(item.line).toBe("Marked final. It stays a Draft at ₱100.00 until the open asks are paid: Freight, Brokerage Fee.");
  });

  it("reads Final once nothing holds it back", () => {
    const item = withDigest({ costsComplete: true, money: { landedFigureText: "₱100.00", landedStatus: "final", landedOpenAsks: { count: 0, counted: 0, leftOut: 0, supplier: 0, names: [] } } });
    expect(item.line).toBe("Final at ₱100.00.");
  });

  it("never reads a figure that is not available as Final", () => {
    const item = withDigest({ costsComplete: true, money: { landedFigureText: "Not available yet", landedStatus: "unavailable", landedOpenAsks: { count: 0, counted: 0, leftOut: 0, supplier: 0, names: [] } } });
    expect(item.line).not.toMatch(/Final/);
    expect(item.line).toBe("Not available yet.");
  });
});
