import { describe, expect, it } from "vitest";
import { areaOnDay, facilityStatus, isDue, statusWord, weekdaysText } from "./facilityStatus";

// 2026-03-02 is a Monday, 2026-03-07 a Saturday.
const MONDAY = "2026-03-02";
const SATURDAY = "2026-03-07";
const room = (extra = {}) => ({ id: "a", weekdays: null, active: true, created_at: "2026-01-01T00:00:00Z", retired_at: null, ...extra });

describe("facilityStatus", () => {
  it("is Not yet until the day has a row", () => {
    expect(facilityStatus(room(), null, null, MONDAY)).toBe("not_yet");
  });

  it("is what the day's row says", () => {
    expect(facilityStatus(room(), { status: "clean" }, null, MONDAY)).toBe("clean");
    expect(facilityStatus(room(), { status: "skipped" }, null, MONDAY)).toBe("skipped");
  });

  it("is Not due today on a weekday outside the schedule, unless it was handled", () => {
    const weekdaysOnly = room({ weekdays: [1, 2, 3, 4, 5] });
    expect(facilityStatus(weekdaysOnly, null, null, SATURDAY)).toBe("not_due");
    expect(facilityStatus(weekdaysOnly, { status: "clean" }, null, SATURDAY)).toBe("clean");
    expect(facilityStatus(weekdaysOnly, null, null, MONDAY)).toBe("not_yet");
  });

  it("is Needs cleaning while a report is open, over every other status", () => {
    const report = { status: "open" };
    expect(facilityStatus(room(), { status: "clean" }, report, MONDAY)).toBe("needs_cleaning");
    expect(facilityStatus(room({ weekdays: [1] }), null, report, SATURDAY)).toBe("needs_cleaning");
  });

  it("counts Sunday as weekday 7", () => {
    expect(isDue(room({ weekdays: [7] }), "2026-03-08")).toBe(true);
    expect(isDue(room({ weekdays: [1] }), "2026-03-08")).toBe(false);
  });
});

describe("statusWord", () => {
  it("uses the glossary's words, and Not cleaned on a past day", () => {
    expect(["clean", "not_yet", "needs_cleaning", "skipped", "not_due"].map((s) => statusWord(s))).toEqual([
      "Clean", "Not yet", "Needs cleaning", "Skipped", "Not due today",
    ]);
    expect(statusWord("not_yet", { past: true })).toBe("Not cleaned");
    expect(statusWord("clean", { past: true })).toBe("Clean");
  });
});

describe("areaOnDay", () => {
  it("lists an area from the day it was added until the day it was retired", () => {
    const area = room({ created_at: "2026-03-02T01:00:00Z", active: false, retired_at: "2026-03-05T01:00:00Z" });
    expect(areaOnDay(area, "2026-03-01", null)).toBe(false);
    expect(areaOnDay(area, "2026-03-02", null)).toBe(true);
    expect(areaOnDay(area, "2026-03-04", null)).toBe(true);
    expect(areaOnDay(area, "2026-03-05", null)).toBe(false);
  });

  it("always lists an area on a day something was done to it", () => {
    const area = room({ active: false, retired_at: "2026-03-05T01:00:00Z" });
    expect(areaOnDay(area, "2026-03-09", { status: "clean" })).toBe(true);
  });

  it("reads the day it was added in Manila", () => {
    // 17:00 UTC on Mar 1 is already Mar 2 in Manila.
    expect(areaOnDay(room({ created_at: "2026-03-01T17:00:00Z" }), "2026-03-01", null)).toBe(false);
  });
});

describe("weekdaysText", () => {
  it("says every day, or names the days", () => {
    expect(weekdaysText(null)).toBe("Every day");
    expect(weekdaysText([1, 5, 7])).toBe("Mon, Fri, Sun");
  });
});
