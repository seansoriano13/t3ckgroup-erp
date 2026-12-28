import { describe, expect, it } from "vitest";
import { knownRate, likelyPaymentTypo, likelyTypo } from "./likelyTypo";

const php = (typed, expected, over) => likelyTypo({ typed, expected, currency: "PHP", expectedCurrency: "PHP", ...over });
const eur = (typed, expected, over) => likelyTypo({ typed, expected, currency: "EUR", expectedCurrency: "EUR", rate: 62, ...over });

describe("likelyTypo", () => {
  it("sees two neighbouring digits swapped, across the decimal point too", () => {
    expect(php(5140, 5410)).toEqual({ kind: "swap", text: "Two digits may be swapped: 5,140 and 5,410." });
    expect(php(12.34, 13.24).kind).toBe("swap");
    expect(php(1234.56, 1234.65).text).toBe("Two digits may be swapped: 1,234.56 and 1,234.65.");
  });

  it("sees a zero missing or extra, at the end or inside", () => {
    expect(php(500, 5000)).toEqual({ kind: "zero", text: "A zero may be missing: 500 and 5,000." });
    expect(php(50000, 5000)).toEqual({ kind: "zero", text: "There may be an extra zero: 50,000 and 5,000." });
    expect(php(1050, 10050).kind).toBe("zero");
    expect(php(100500, 10500).kind).toBe("zero");
  });

  it("calls exactly 10 times a zero, and 100 times or more the decimal point", () => {
    expect(php(123456.7, 12345.67).kind).toBe("zero");
    expect(php(1234.5, 12345).kind).toBe("zero");
    expect(php(500000, 5000).kind).toBe("decimal");
    expect(php(123.45, 12345)).toEqual({ kind: "decimal", text: "The decimal point may have moved: 123.45 and 12,345." });
    expect(php(12345000, 12345).kind).toBe("decimal");
  });

  it("sees VAT added or left out, within rounding", () => {
    expect(php(5600, 5000)).toEqual({ kind: "vat", text: "VAT may be added: 5,600 is 5,000 plus 12%." });
    expect(php(5000, 5600)).toEqual({ kind: "vat", text: "VAT may be left out: 5,000 plus 12% is 5,600." });
    expect(php(1382.71, 1234.56).kind).toBe("vat");
    expect(php(1383, 1234.56).kind).toBe("vat");
    expect(php(1102.29, 1234.56).kind).toBe("vat");
  });

  it("sees the same figure under another currency", () => {
    expect(likelyTypo({ typed: 800, expected: 800, currency: "PHP", expectedCurrency: "EUR" })).toEqual({
      kind: "currency",
      text: "The currency may be wrong: 800 PHP and 800 EUR are the same figure.",
    });
    // Another currency with another figure is not compared digit by digit.
    expect(likelyTypo({ typed: 8000, expected: 800, currency: "PHP", expectedCurrency: "EUR", rate: 62 })).toBeNull();
  });

  it("sees a figure that was converted at the known rate, give or take a little", () => {
    expect(eur(49600, 800)).toEqual({ kind: "currency", text: "This may be in another currency: 49,600 is about 800 EUR converted." });
    expect(eur(49350, 800).kind).toBe("currency");
    expect(eur(48000, 800)).toBeNull();
    expect(eur(49600, 800, { rate: null })).toBeNull();
  });

  it("stays quiet when two kinds fit", () => {
    // A rate of 10 makes ten times both a zero and another currency.
    expect(eur(8000, 800, { rate: 10 })).toBeNull();
  });

  it("stays quiet when nothing fits, or the two agree", () => {
    expect(php(5000, 5000)).toBeNull();
    expect(php(5321, 5000)).toBeNull();
    expect(php(5141, 5410)).toBeNull();
  });

  it("stays quiet, and never throws, on amounts it can't read", () => {
    for (const bad of [null, undefined, 0, -500, NaN, Infinity, "500", 1e20]) {
      expect(php(bad, 5000)).toBeNull();
      expect(php(500, bad)).toBeNull();
    }
    expect(likelyTypo()).toBeNull();
  });
});

describe("likelyPaymentTypo", () => {
  it("names the one payment that looks mistyped against what the others leave to pay", () => {
    expect(likelyPaymentTypo({ amounts: [3000, 70000], order: 10000, currency: "PHP" }).text).toBe("There may be an extra zero: 70,000 and 7,000.");
  });

  it("stays quiet when none or both look mistyped, or there is no order amount", () => {
    expect(likelyPaymentTypo({ amounts: [8000, 8000], order: 10000, currency: "PHP" })).toBeNull();
    expect(likelyPaymentTypo({ amounts: [5600], order: null, currency: "PHP" })).toBeNull();
  });
});

describe("knownRate", () => {
  it("takes the payments' rate, else the Landed Cost's reference rate, else none", () => {
    expect(knownRate({ currency: "EUR", payments: [{ amount: 100, forex_rate: 62 }] })).toBe(62);
    expect(knownRate({ currency: "EUR", payments: [], landedCost: { rate: { rate: 61 } } })).toBe(61);
    expect(knownRate({ currency: "PHP" })).toBeNull();
    expect(knownRate(null)).toBeNull();
  });
});
