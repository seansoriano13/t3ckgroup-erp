import { describe, expect, it } from "vitest";

import { notAskedYet, notAskedYetNames, paidCharges, paymentQueue } from "./ipasPaymentQueue";

const ask = (id, over = {}) => ({ id, purpose: "balance", amount: 5, priority: "high", asked_at: "2026-12-05T01:00:00Z", closed_at: null, ...over });
const blank = (id, kind, over = {}) => ({ id, kind_id: kind, kindLabel: kind, amount_php: null, ...over });

describe("paymentQueue", () => {
  it("holds every open ask, product and charges alike, most urgent first and then oldest", () => {
    const ipas = {
      payment_asks: [
        ask("medium", { priority: "medium", asked_at: "2026-12-01T01:00:00Z" }),
        ask("high-new", { asked_at: "2026-12-08T01:00:00Z" }),
        ask("high-old", { purpose: "charge", charge_kind_id: "k", asked_at: "2026-12-02T01:00:00Z" }),
        ask("urgent", { priority: "very_high", asked_at: "2026-12-09T01:00:00Z" }),
        ask("paid", { priority: "very_high", closed_at: "2026-12-06T00:00:00Z" }),
      ],
    };
    expect(paymentQueue(ipas).map((row) => row.id)).toEqual(["urgent", "high-old", "high-new", "medium"]);
  });

  it("is empty with nothing asked", () => {
    expect(paymentQueue({})).toEqual([]);
    expect(paymentQueue(null)).toEqual([]);
  });
});

describe("notAskedYet and paidCharges", () => {
  it("splits the charges by their amount: 0 counts as paid", () => {
    const ipas = { charges: [blank("a", "Freight"), { id: "b", kind_id: "Duties", amount_php: 0 }, { id: "c", kind_id: "Stamp", amount_php: 5 }] };
    expect(paidCharges(ipas).map((row) => row.id)).toEqual(["b", "c"]);
    expect(notAskedYet(ipas).map((row) => row.id)).toEqual(["a"]);
    expect(notAskedYetNames(ipas)).toEqual(["Freight"]);
  });

  it("hides a reminder while its kind is asked for, and brings it back when the ask is withdrawn", () => {
    const charges = [blank("a", "Freight"), blank("b", "Duties")];
    const freight = ask("x", { purpose: "charge", charge_kind_id: "Freight" });
    expect(notAskedYet({ charges, payment_asks: [freight] }).map((row) => row.id)).toEqual(["b"]);
    expect(notAskedYet({ charges, payment_asks: [{ ...freight, closed_at: "2026-12-06", closed_reason: "withdrawn" }] }).map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("hides a reminder whose kind is already paid", () => {
    expect(notAskedYet({ charges: [blank("a", "Freight"), { id: "b", kind_id: "Freight", amount_php: 900 }] })).toEqual([]);
  });

  it("never hides one that carries a file, and keeps one with no kind", () => {
    const paid = { id: "p", kind_id: "Freight", amount_php: 900 };
    expect(notAskedYet({ charges: [paid, blank("a", "Freight", { attachment_url: "x.pdf" }), blank("b", null)] }).map((row) => row.id)).toEqual(["a", "b"]);
  });
});
