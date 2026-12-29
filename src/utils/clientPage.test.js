import { describe, it, expect } from "vitest";
import { clientHref, deliveryTiming } from "./clientPage";

describe("deliveryTiming", () => {
  it("says how far from the deadline it was delivered", () => {
    expect(deliveryTiming("2026-03-10", "2026-03-13")).toBe("3 days late");
    expect(deliveryTiming("2026-03-10", "2026-03-09")).toBe("1 day early");
    expect(deliveryTiming("2026-03-10", "2026-03-10")).toBe("On the deadline");
  });

  it("is blank when a day is missing", () => {
    expect(deliveryTiming(null, "2026-03-10")).toBe("");
    expect(deliveryTiming("2026-03-10", null)).toBe("");
  });
});

describe("clientHref", () => {
  it("is null for an SOR with no client record", () => {
    expect(clientHref(null)).toBeNull();
    expect(clientHref("abc")).toBe("/clients/abc");
  });
});
