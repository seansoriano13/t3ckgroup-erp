import { describe, expect, it } from "vitest";
import { ipasDateMax } from "@/utils/ipasDateLimits";

import {
  BY_HAND,
  changeCount,
  changedKeys,
  chargeFromAsk,
  chargeMoneyPatch,
  formFromIpas,
  missingFields,
  newChargeDraft,
  newDocumentDraft,
  newPaymentDraft,
  paymentFromAsk,
  planIsEmpty,
  planSave,
  requiredFields,
  sectionProgress,
} from "./editFormModel";

const ipas = (over = {}) => ({
  overrides: {
    entity: { overridden: false, value: "T3ck Trading", odoo: "T3ck Trading" },
    source_doc: { overridden: false, value: null, odoo: null },
    analytic: { overridden: true, value: "A-1", odoo: "A-0" },
  },
  remarks: "",
  contact: "",
  piNumber: "",
  piQtAmount: null,
  googleSheet: false,
  ganttChart: false,
  item_location_id: null,
  buyerFacts: [],
  currency: "PHP",
  payments: [],
  charges: [],
  documents: [],
  bankDetails: null,
  freight_service_id: null,
  landedCostSplit: "value",
  computationStatus: "encoding",
  ...over,
});

describe("IPAS edit form model", () => {
  it("starts from the stored values, with an override box blank until it is overridden", () => {
    const form = formFromIpas(ipas({ contact: "R. Cruz", piQtAmount: 8400 }));
    expect(form).toMatchObject({ entity: "", analytic: "A-1", contact: "R. Cruz", piQtAmount: "8400" });
  });

  it("asks for no Item Location on a Direct delivery (#1158)", () => {
    const form = formFromIpas(ipas({ contact: "R. Cruz", direct_delivery: true }));
    expect(form.directDelivery).toBe(true);
    expect(missingFields(form).map((m) => m.id)).not.toContain("f-location");
    expect(missingFields({ ...form, directDelivery: false }).map((m) => m.id)).toContain("f-location");
  });

  it("lists the required boxes still empty and counts them per section", () => {
    const form = formFromIpas(ipas({ contact: "R. Cruz" }));
    expect(missingFields(form).map((m) => m.id)).toEqual(["f-piNumber", "f-piQtAmount", "f-location"]);
    const progress = sectionProgress(form);
    expect(progress.find((p) => p.key === "order")).toMatchObject({ total: 3, left: 2, done: 1 });
    expect(progress.find((p) => p.key === "delivery")).toMatchObject({ total: 1, left: 1 });
    expect(progress.find((p) => p.key === "payments")).toMatchObject({ total: 0 });
  });

  it("sends only what changed: a reset for a cleared override, the header fields together", () => {
    const base = formFromIpas(ipas());
    const form = { ...base, analytic: "", entity: "TG", contact: " R. Cruz ", googleSheet: true, location: "opt-1" };
    expect(changedKeys(form, base)).toEqual(expect.arrayContaining(["analytic", "entity", "contact", "googleSheet", "location"]));
    const plan = planSave(form, base);
    expect(plan.overrides).toEqual(expect.arrayContaining([{ field: "analytic", reset: true }, { field: "entity", value: "TG" }]));
    expect(plan.header).toEqual({ supplierContact: "R. Cruz", googleSheet: true });
    expect(plan.location).toBe("opt-1");
    expect(plan.error).toBeNull();
    expect(planIsEmpty(plan)).toBe(false);
  });

  it("is empty when nothing changed and refuses a half-typed amount with a sentence", () => {
    const base = formFromIpas(ipas());
    expect(planIsEmpty(planSave(base, base))).toBe(true);
    expect(planSave({ ...base, piQtAmount: "12k" }, base).error).toBe("P.I/QT Amount must be a number.");
  });

  describe("the money, typed in place", () => {
    const saved = {
      id: "pay-1",
      kind: "payment",
      paid_on: "2026-10-01",
      amount: 8325,
      php_debited: null,
      charge_fee_php: 0,
      method_id: "m-1",
      check_no: null,
      proof_url: null,
    };

    it("starts an old payment with a stored rate on that rate and blank pesos, and a pesos-only payment on its pesos (#1278)", () => {
      const form = formFromIpas(ipas({ payments: [{ ...saved, id: "a", forex_rate: 56.5, php_debited: 470362.5 }, { ...saved, id: "b", forex_rate: null, php_debited: 468642.36 }] }));
      expect(form.payments[0]).toMatchObject({ forexRate: "56.5", phpDebited: "" });
      expect(form.payments[1]).toMatchObject({ forexRate: "", phpDebited: "468642.36" });
    });

    it("starts from the stored payments, charges, documents, bank details, freight and spread", () => {
      const form = formFromIpas(
        ipas({
          payments: [saved],
          charges: [{ id: "c-1", kind_id: "k-1", charged_on: "2026-10-02", amount_php: 300 }],
          documents: [{ id: "d-1", purchasingHas: true, financeHas: false, attachmentUrl: null }],
          bankDetails: { bankName: "BDO", accountName: "Scorpe", accountNumber: "0012" },
          freight_service_id: "f-1",
          landedCostSplit: "quantity",
        }),
      );
      expect(form.payments).toEqual([expect.objectContaining({ id: "pay-1", amount: "8325", methodId: "m-1", forexRate: "" })]);
      expect(form.charges[0]).toMatchObject({ kindId: "k-1", amountPhp: "300" });
      expect(form.documents[0]).toMatchObject({ purchasingHas: true, files: [] });
      expect(form).toMatchObject({ bankName: "BDO", freight: "f-1", split: "quantity", computationStatus: "encoding" });
    });

    it("counts the boxes the old dialogs required: a payment's date, amount and method, a charge's kind, date and amount", () => {
      const base = formFromIpas(ipas({ contact: "R. Cruz", piNumber: "PI-1", piQtAmount: 1 }));
      const payment = newPaymentDraft("", "paid");
      const charge = newChargeDraft("", "paid");
      const form = { ...base, payments: [payment], charges: [charge] };
      expect(missingFields(form).map((m) => m.id)).toEqual([
        `pay-${payment.key}-amount`,
        `pay-${payment.key}-methodId`,
        `chg-${charge.key}-kindId`,
        `chg-${charge.key}-amountPhp`,
        "f-location",
      ]);
      const progress = sectionProgress(form);
      expect(progress.find((p) => p.key === "order")).toMatchObject({ total: 3, left: 0 });
      // Both are new, so both are typed in 2 · Payments (ADR 0063).
      expect(progress.find((p) => p.key === "payments")).toMatchObject({ total: 8, left: 4 });
      expect(progress.find((p) => p.key === "costs")).toMatchObject({ total: 0, left: 0 });
      expect(progress.find((p) => p.key === "delivery")).toMatchObject({ total: 1, left: 1 });
    });

    it("never asks for the forex rate: it is optional on a foreign-currency PO (#604)", () => {
      const payment = newPaymentDraft("", "paid");
      const php = { ...formFromIpas(ipas()), payments: [payment] };
      const usd = { ...formFromIpas(ipas({ currency: "USD" })), payments: [payment] };
      expect(missingFields(php).map((m) => m.id)).not.toContain(`pay-${payment.key}-forexRate`);
      expect(missingFields(usd).map((m) => m.id)).not.toContain(`pay-${payment.key}-forexRate`);
    });

    it("needs a new document's pick, and its name when typed by hand", () => {
      const base = formFromIpas(ipas());
      const doc = newDocumentDraft(true);
      expect(missingFields({ ...base, documents: [doc] }).map((m) => m.label)).toContain("New document 1");
      const byHand = { ...doc, choice: BY_HAND };
      expect(missingFields({ ...base, documents: [byHand] }).map((m) => m.label)).toContain("New document 1 name");
    });

    it("needs Paid already or For payment on a new payment row, and refuses to save without it (#1225)", () => {
      const base = formFromIpas(ipas({ contact: "R. Cruz", piNumber: "PI-1", piQtAmount: 1 }));
      const blank = newPaymentDraft();
      expect(blank.mode).toBe("");
      const form = { ...base, payments: [blank] };
      expect(missingFields(form).map((m) => m.id)).toContain(`pay-${blank.key}-mode`);
      // Nothing else is asked until the pick is made.
      expect(missingFields(form).map((m) => m.id)).not.toContain(`pay-${blank.key}-methodId`);
      const plan = planSave(form, base);
      expect(plan.error).toMatch(/Pick Paid already or For payment/);
    });

    it("plans a row picked as For payment as an ask, needing only an amount and priority (#1225)", () => {
      const base = formFromIpas(ipas({ contact: "R. Cruz", piNumber: "PI-1", piQtAmount: 1 }));
      const row = { ...newPaymentDraft("", "ask"), amount: "3000", askPurpose: "balance", askNote: " Friday " };
      const form = { ...base, payments: [row] };
      expect(missingFields(form).map((m) => m.id)).not.toContain(`pay-${row.key}-methodId`);
      expect(missingFields(form).map((m) => m.id)).not.toContain(`pay-${row.key}-paidOn`);
      const plan = planSave(form, base);
      expect(plan.error).toBeNull();
      expect(plan.payments.add).toEqual([]);
      expect(plan.asks.add).toEqual([{ key: row.key, values: { amount: 3000, purpose: "balance", priority: "high", note: "Friday", percent: null, currency: null } }]);
      expect(planIsEmpty(plan)).toBe(false);
      expect(planSave({ ...form, payments: [{ ...row, amount: "" }] }, base).error).toMatch(/Amount must be a number/);
    });

    it("plans new and changed rows apart, and the rest of the money after the header", () => {
      const base = formFromIpas(ipas({ payments: [saved], documents: [{ id: "d-1", purchasingHas: false, financeHas: false, attachmentUrl: null }] }));
      const added = { ...newPaymentDraft("", "paid"), amount: "100", methodId: "m-1" };
      const form = {
        ...base,
        freight: "f-9",
        split: "equal",
        computationStatus: "encoded",
        bankName: "BPI",
        payments: [{ ...base.payments[0], amount: "8000" }, added],
        documents: [{ ...base.documents[0], purchasingHas: true, files: [{ url: "https://x/y.pdf", fileName: "y.pdf" }] }, { ...newDocumentDraft(), choice: "kind-1" }],
      };
      expect(changeCount(form, base)).toBe(8);
      const plan = planSave(form, base);
      expect(plan.error).toBeNull();
      expect(plan.header).toEqual({ freightServiceId: "f-9", landedCostSplit: "equal" });
      expect(plan.payments.update).toEqual([expect.objectContaining({ id: "pay-1", values: expect.objectContaining({ amount: "8000" }) })]);
      expect(plan.payments.add).toEqual([expect.objectContaining({ key: added.key })]);
      expect(plan.documents.update).toEqual([{ key: "d-1", id: "d-1", purchasing: true, addFiles: [{ url: "https://x/y.pdf", fileName: "y.pdf" }] }]);
      expect(plan.documents.add).toEqual([expect.objectContaining({ choice: { kindId: "kind-1" } })]);
      expect(plan.bank).toEqual({ bankName: "BPI", accountName: "", accountNumber: "" });
      expect(plan.status).toBe("encoded");
      expect(planIsEmpty(plan)).toBe(false);
    });

    it("refuses a payment, a charge and a date outside 2015-01-01..today, and takes today", () => {
      const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      const base = formFromIpas(ipas());
      const pay = (paidOn) => ({ ...base, payments: [{ ...newPaymentDraft("", "paid"), amount: "5", methodId: "m-1", paidOn }] });
      expect(planSave(pay(tomorrow), base).error).toBe("Payment 1: The payment date cannot be after today.");
      expect(planSave(pay("2014-12-31"), base).error).toBe("Payment 1: The payment date cannot be before January 1, 2015.");
      expect(planSave(pay(ipasDateMax()), base).error).toBeNull();
      const chg = (chargedOn) => ({ ...base, charges: [{ ...newChargeDraft("", "paid"), kindId: "k-1", amountPhp: "10", chargedOn }] });
      expect(planSave(chg(tomorrow), base).error).toBe("Charge 1: The charge date cannot be after today.");
      expect(planSave(chg("2014-12-31"), base).error).toBe("Charge 1: The charge date cannot be before January 1, 2015.");
      expect(planSave(chg(ipasDateMax()), base).error).toBeNull();
    });

    it("sends nothing and says why when a payment can't be saved yet", () => {
      const base = formFromIpas(ipas());
      const bad = { ...newPaymentDraft("", "paid"), amount: "12abc", methodId: "m-1" };
      expect(planSave({ ...base, payments: [bad] }, base).error).toBe("Payment 1: Amount must be a number more than zero.");
      const noMethod = { ...newPaymentDraft("", "paid"), amount: "5" };
      expect(planSave({ ...base, payments: [noMethod] }, base).error).toBe("Payment 1: Pick the payment method.");
      const foreign = formFromIpas(ipas({ currency: "USD" }));
      // Pesos taken from the bank may be left blank on a foreign PO (#604); a given figure must be above zero.
      const noPhp = { ...newPaymentDraft("", "paid"), amount: "5", methodId: "m-1" };
      expect(planSave({ ...foreign, payments: [noPhp] }, foreign).error).toBeNull();
      const zeroPhp = { ...noPhp, phpDebited: "0" };
      expect(planSave({ ...foreign, payments: [zeroPhp] }, foreign).error).toBe(
        "Payment 1: Pesos taken from the bank must be a number more than zero, or left blank.",
      );
      expect(planSave({ ...base, charges: [newChargeDraft("", "paid")] }, base).error).toBe("Charge 1: Pick the kind of charge.");
    });

    it("plans a request in pesos on a foreign-currency PO with no % of order, and ignores the switch on a peso PO (#1277)", () => {
      const foreign = formFromIpas(ipas({ currency: "USD", contact: "R. Cruz", piNumber: "PI-1", piQtAmount: 1 }));
      const row = { ...newPaymentDraft("", "ask"), amount: "3000", percentOfOrder: "30", askCurrency: "PHP" };
      const plan = planSave({ ...foreign, payments: [row] }, foreign);
      expect(plan.error).toBeNull();
      expect(plan.asks.add[0].values).toMatchObject({ amount: 3000, percent: null, currency: "PHP" });
      // A half-typed percent does not block a pesos request; back on USD it does.
      expect(planSave({ ...foreign, payments: [{ ...row, askCurrency: "", percentOfOrder: "abc" }] }, foreign).error).toMatch(/% of order/);
      expect(planSave({ ...foreign, payments: [{ ...row, percentOfOrder: "abc" }] }, foreign).error).toBeNull();
      const peso = formFromIpas(ipas());
      expect(planSave({ ...peso, payments: [{ ...row, percentOfOrder: "" }] }, peso).asks.add[0].values).toMatchObject({ currency: null });
    });

    it("will not save a new charge row until Paid already or For payment is picked (#1227)", () => {
      const base = formFromIpas(ipas());
      const row = { ...newChargeDraft(), kindId: "k-1", amountPhp: "10" };
      expect(planSave({ ...base, charges: [row] }, base).error).toBe("Charge 1: Pick Paid already or For payment.");
      expect(requiredFields({ ...base, charges: [row] }).find((f) => f.id === `chg-${row.key}-mode`)).toMatchObject({ filled: false });
    });

    it("plans a charge row picked as For payment as a Charge ask of that kind and currency (#1227)", () => {
      const base = formFromIpas(ipas());
      const row = { ...newChargeDraft("", "ask"), kindId: "k-1", amountPhp: "700", askCurrency: "usd", askNote: " by Friday " };
      const plan = planSave({ ...base, charges: [row] }, base);
      expect(plan.error).toBeNull();
      expect(plan.charges.add).toEqual([]);
      expect(plan.asks.add).toEqual([
        { key: row.key, values: { amount: 700, purpose: "charge", chargeKindId: "k-1", currency: "USD", priority: "high", note: "by Friday", percent: null } },
      ]);
      expect(planSave({ ...base, charges: [{ ...row, kindId: "" }] }, base).error).toBe("Charge 1: Pick the kind of charge.");
      expect(planSave({ ...base, charges: [{ ...row, askCurrency: "P" }] }, base).error).toBe("Charge 1: Give the currency as three letters, like PHP.");
    });

    it("plans a charge typed in another currency with its amount and rate, and refuses it without them", () => {
      const base = formFromIpas(ipas());
      const row = { ...newChargeDraft("", "paid"), kindId: "k-1", currency: "USD", amountForeign: "100", rate: "58.5", amountPhp: "5850" };
      const plan = planSave({ ...base, charges: [row] }, base);
      expect(plan.error).toBeNull();
      expect(plan.charges.add[0].values).toMatchObject({ currency: "USD", amountForeign: "100", rate: "58.5", amountPhp: "5850" });
      expect(planSave({ ...base, charges: [{ ...row, rate: "" }] }, base).error).toBe("Charge 1: Give the rate: pesos for one USD.");
      expect(planSave({ ...base, charges: [{ ...row, amountForeign: "" }] }, base).error).toBe("Charge 1: Amount in USD must be a number more than zero.");
      expect(planSave({ ...base, charges: [{ ...row, currency: "US" }] }, base).error).toBe("Charge 1: Give the currency as three letters, like USD.");
      const ids = requiredFields({ ...base, charges: [row] }).map((f) => f.id);
      expect(ids).toContain(`chg-${row.key}-rate`);
      expect(ids).not.toContain(`chg-${row.key}-amountPhp`);
    });

    it("sends the ask a charge pays (#1227)", () => {
      const base = formFromIpas(ipas());
      const row = { ...newChargeDraft("a-1", "paid"), kindId: "k-1", amountPhp: "10" };
      expect(planSave({ ...base, charges: [row] }, base).charges.add[0].values.askId).toBe("a-1");
    });

    it("leaves a charge not asked yet out of the form, and asks for the amount of a paid one that was cleared (ADR 0063)", () => {
      const form = formFromIpas(
        ipas({
          charges: [
            { id: "c-1", kind_id: "k-1", charged_on: null, amount_php: null },
            { id: "c-2", kind_id: "k-2", charged_on: "2026-10-02", amount_php: 500 },
          ],
        }),
      );
      expect(form.charges.map((row) => row.id)).toEqual(["c-2"]);
      expect(sectionProgress(form).find((p) => p.key === "costs")).toMatchObject({ left: 0, complete: true });

      const cleared = { ...form, charges: [{ ...form.charges[0], amountPhp: "" }] };
      const costs = sectionProgress(cleared).find((p) => p.key === "costs");
      expect(costs.complete).toBe(false);
      expect(costs.left).toBe(1);
    });

    it("asks for a saved payment's boxes in 3 · Costs, where it is corrected (ADR 0063)", () => {
      const form = formFromIpas(ipas({ payments: [{ ...saved, method_id: null }] }));
      expect(missingFields(form).find((m) => m.id === "pay-pay-1-methodId")).toMatchObject({ section: "costs" });
    });

    it("fills a payment and a charge from the ask they pay, in the currency asked", () => {
      const usd = ipas({ currency: "USD" });
      expect(paymentFromAsk({ id: "a", purpose: "down_payment", amount: "800", percent_of_order: 30 }, usd)).toEqual({ askId: "a", kind: "down_payment", amount: "800", phpDebited: "", percentOfOrder: "30" });
      expect(paymentFromAsk({ id: "a", purpose: "balance", amount: 3000, currency: "PHP" }, usd)).toMatchObject({ amount: "", phpDebited: "3000" });
      expect(chargeFromAsk({ id: "b", charge_kind_id: "k-1", amount: 400, currency: "PHP" })).toMatchObject({ askId: "b", kindId: "k-1", currency: "PHP", amountPhp: "400", amountForeign: "" });
      expect(chargeFromAsk({ id: "b", charge_kind_id: "k-1", amount: 70, currency: "usd" })).toMatchObject({ currency: "USD", amountPhp: "", amountForeign: "70" });
    });

    it("works a charge's pesos out again when its amount, rate or currency changes", () => {
      const row = { ...newChargeDraft("", "paid"), currency: "USD", amountForeign: "70", rate: "" };
      expect(chargeMoneyPatch(row, { rate: "58" })).toEqual({ rate: "58", amountPhp: "4060" });
      expect(chargeMoneyPatch({ ...row, rate: "58" }, { amountForeign: "" })).toEqual({ amountForeign: "", amountPhp: "" });
      // Back to pesos: the pesos worked out stay, the foreign boxes empty.
      expect(chargeMoneyPatch({ ...row, rate: "58", amountPhp: "4060" }, { currency: "PHP" })).toEqual({ currency: "PHP", amountForeign: "", rate: "" });
    });

    it("section 2 is complete when all required fields and charges have amounts", () => {
      const form = formFromIpas(
        ipas({
          charges: [{ id: "c-1", kind_id: "k-1", charged_on: "2026-10-02", amount_php: 500 }],
        }),
      );
      const progress = sectionProgress(form);
      const finance = progress.find((p) => p.key === "costs");
      expect(finance.complete).toBe(true);
      expect(finance.left).toBe(0);
    });
  });
});

describe("the stepper's Filled state", () => {
  const filledOf = (form, key) => sectionProgress(form).find((p) => p.key === key).filled;

  it("never marks Order filled: it has required fields", () => {
    const form = formFromIpas(ipas());
    expect(filledOf(form, "order")).toBe(false);
    expect(filledOf({ ...form, remarks: "Rush" }, "order")).toBe(false);
  });

  it("never marks Delivery filled: the Item Location is a required field there", () => {
    const form = formFromIpas(ipas({ item_location_id: "opt-1" }));
    expect(filledOf({ ...form, delivered: "2026-10-01" }, "delivery")).toBe(false);
    expect(filledOf({ ...form, actualChecking: true }, "delivery")).toBe(false);
  });

  it("marks Documents filled once one is listed, and Payments not while empty", () => {
    const form = formFromIpas(ipas());
    expect(filledOf(form, "payments")).toBe(false);
    expect(filledOf(form, "documents")).toBe(false);
    expect(filledOf({ ...form, documents: [{ ...newDocumentDraft(), id: "d1" }] }, "documents")).toBe(true);
  });

  it("never marks a section with required fields", () => {
    const form = formFromIpas(ipas({ contact: "R. Cruz", piNumber: "PI-1", piQtAmount: 10, item_location_id: "opt-1" }));
    expect(filledOf({ ...form, remarks: "x" }, "order")).toBe(false);
  });

  it("marks Costs only once Landed Cost is final", () => {
    const form = formFromIpas(ipas());
    expect(filledOf({ ...form, computationStatus: "encoded" }, "costs")).toBe(false);
    expect(filledOf({ ...form, computationStatus: "lc_odoo_done" }, "costs")).toBe(true);
  });
});
