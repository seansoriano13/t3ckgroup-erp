import { describe, expect, it } from "vitest";
import { orderProgress, paymentsProgress } from "./sectionRules";
import { sectionState } from "./digest";

describe("orderProgress", () => {
  it("is done with name, P.I # and amount", () => {
    expect(orderProgress({ contact: "Acme", piNumber: "PI-1", piQtAmount: 0 }).done).toBe(true);
  });
  it("names what is missing", () => {
    const r = orderProgress({ contact: " ", piNumber: "PI-1", piQtAmount: null });
    expect(r.done).toBe(false);
    expect(r.detail).toBe("Needs Supplier's name, P.I/QT Amount");
  });
});

describe("paymentsProgress (ADR 0063)", () => {
  const paid = [{ paid_on: "2026-01-02", proof_url: "x", rate: 56 }];
  const ask = { id: "a", purpose: "balance", amount: 5, closed_at: null };
  it("waits with no payments", () => {
    expect(paymentsProgress({ currency: "USD", payments: [] })).toMatchObject({ done: false, detail: "No payments yet" });
  });
  it("waits while the queue holds an ask, and is done once it is empty", () => {
    expect(paymentsProgress({ payments: paid, payment_asks: [ask, { ...ask, id: "b" }] })).toMatchObject({ done: false, toPay: 2, detail: "2 to pay" });
    expect(paymentsProgress({ payments: paid, payment_asks: [{ ...ask, closed_at: "2026-01-03" }] })).toMatchObject({ done: true, detail: "Nothing to pay" });
  });
  it("waits while a usual charge was never asked for", () => {
    expect(paymentsProgress({ payments: paid, charges: [{ id: "c", kind_id: "k", amount_php: null }] })).toMatchObject({ done: false, notAsked: 1, detail: "1 not asked yet" });
  });
  it("feeds the section rows", () => {
    const digest = { order: orderProgress({ contact: "A", piNumber: "1", piQtAmount: 1 }), paymentsProgress: paymentsProgress({ payments: paid }) };
    expect(sectionState("order", digest).state).toBe("done");
    expect(sectionState("payments", digest)).toEqual({ state: "done", detail: "Complete" });
  });
});
