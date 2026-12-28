import { describe, expect, it } from "vitest";
import { daysPastDate, daysPastLabel, isArrivalLate, lateDays, needsArrivalAsk, odooArrivalDay } from "./expectedArrival";

const order = (extra = {}) => ({ state: "open", status: "shipped", expected_on: "2027-01-10", ...extra });

describe("expected arrival", () => {
  it("is not late the day before or on the day, and is one day late the day after", () => {
    expect(lateDays(order(), "2027-01-09")).toBe(0);
    expect(lateDays(order(), "2027-01-10")).toBe(0);
    expect(lateDays(order(), "2027-01-11")).toBe(1);
    expect(daysPastDate("2027-01-10", "2027-01-13")).toBe(3);
  });

  it("words one and many days", () => {
    expect(daysPastLabel(0)).toBe("");
    expect(daysPastLabel(1)).toBe("1 day past its date");
    expect(daysPastLabel(4)).toBe("4 days past its date");
  });

  it("is never late once delivered, filed or cancelled", () => {
    expect(isArrivalLate(order({ status: "delivered" }), "2027-02-01")).toBe(false);
    expect(isArrivalLate(order({ status: "for_payment", status_before_payment: "delivered" }), "2027-02-01")).toBe(false);
    expect(isArrivalLate(order({ state: "filed", status: "done" }), "2027-02-01")).toBe(false);
  });

  it("asks on the way with no day, or once the day passed, but not twice on one day", () => {
    expect(needsArrivalAsk(order({ expected_on: null }), "2027-01-05")).toBe(true);
    expect(needsArrivalAsk(order({ expected_on: null, status: "ordered" }), "2027-01-05")).toBe(false);
    expect(needsArrivalAsk(order({ expected_on: null, expected_skipped_on: "2027-01-05" }), "2027-01-05")).toBe(false);
    expect(needsArrivalAsk(order({ expected_on: null, expected_skipped_on: "2027-01-05" }), "2027-01-06")).toBe(true);
    expect(needsArrivalAsk(order(), "2027-01-10")).toBe(false);
    expect(needsArrivalAsk(order(), "2027-01-11")).toBe(true);
  });

  it("offers Odoo's day only while it is still to come", () => {
    const ipas = { odoo_copy: { po: { date_planned: "2027-01-10" } } };
    expect(odooArrivalDay(ipas, "2027-01-10")).toBe("2027-01-10");
    expect(odooArrivalDay(ipas, "2027-01-11")).toBeNull();
    expect(odooArrivalDay({}, "2027-01-11")).toBeNull();
  });
});
