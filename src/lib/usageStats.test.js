import { describe, expect, it } from "vitest";
import {
  departmentAdoption,
  engagementBuckets,
  percentChange,
  previousRange,
  previousRangeIsKept,
  rangeLength,
  summarizeModuleActions,
  summarizeUsage,
  weekdayAverages,
  weekdayIndex,
} from "./usageStats";

const day = (d, ids) => ({ day: d, people: ids.length, person_ids: ids });

describe("usage ranges", () => {
  it("counts both ends of a range", () => {
    expect(rangeLength({ from: "2026-12-01", to: "2026-12-01" })).toBe(1);
    expect(rangeLength({ from: "2026-12-01", to: "2026-12-30" })).toBe(30);
  });

  it("compares with the same number of days just before", () => {
    expect(previousRange({ from: "2026-12-08", to: "2026-12-14" })).toEqual({ from: "2026-12-01", to: "2026-12-07" });
    expect(previousRange({ from: "2026-03-01", to: "2026-03-01" })).toEqual({ from: "2026-02-28", to: "2026-02-28" });
  });

  it("only compares while the database still keeps every day before", () => {
    const today = "2026-12-14";
    // Last 30 days: the 30 before reach back 60 days, kept.
    expect(previousRangeIsKept({ from: "2026-11-15", to: today }, today)).toBe(true);
    // Last 60 days: the 60 before reach back 120 days, already deleted.
    expect(previousRangeIsKept({ from: "2026-10-16", to: today }, today)).toBe(false);
  });

  it("reads the weekday from the date itself, Monday first", () => {
    expect(weekdayIndex("2026-12-14")).toBe(0); // Monday
    expect(weekdayIndex("2026-12-13")).toBe(6); // Sunday
  });
});

describe("percentChange", () => {
  it("is a fraction, and null with nothing to compare with", () => {
    expect(percentChange(12, 10)).toBeCloseTo(0.2);
    expect(percentChange(5, 10)).toBeCloseTo(-0.5);
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(5, null)).toBeNull();
  });
});

describe("summarizeUsage", () => {
  const range = { from: "2026-12-08", to: "2026-12-14" };
  const overview = {
    days: [
      day("2026-12-08", ["a", "b"]),
      day("2026-12-09", ["a"]),
      day("2026-12-10", ["a", "b", "c"]),
      day("2026-12-11", []),
      day("2026-12-12", ["a"]),
      day("2026-12-13", []),
      day("2026-12-14", ["a", "b"]),
    ],
    pages: [],
    people: [
      { id: "a", name: "Ana", department: "SALES", visits: 30, days: 5 },
      { id: "b", name: "Ben", department: "SALES", visits: 9, days: 3 },
      { id: "c", name: "Cy", department: "HR", visits: 1, days: 1 },
      { id: "d", name: "Dee", department: "HR", visits: 0, days: 0 },
      { id: "e", name: "Eve", department: null, visits: 0, days: 0 },
    ],
  };
  const s = summarizeUsage(overview, range);

  it("counts different people, not people-days", () => {
    expect(s.activePeople).toBe(3);
    expect(s.totalPeople).toBe(5);
    expect(s.adoption).toBeCloseTo(0.6);
    expect(s.inactivePeople).toBe(2);
  });

  it("works out DAU, WAU and stickiness", () => {
    // 2 + 1 + 3 + 0 + 1 + 0 + 2 = 9 people-days over 7 days.
    expect(s.avgDaily).toBeCloseTo(9 / 7);
    expect(s.weeklyActive).toBe(3);
    expect(s.stickiness).toBeCloseTo(9 / 7 / 3);
  });

  it("totals visits and finds the busiest day", () => {
    expect(s.totalVisits).toBe(40);
    expect(s.visitsPerPerson).toBeCloseTo(40 / 3);
    expect(s.peak).toEqual({ day: "2026-12-10", people: 3 });
  });

  it("has no weekly figure for a range under 7 days, and nothing busy when no one came", () => {
    const short = summarizeUsage({ days: [day("2026-12-14", [])], pages: [], people: [] }, { from: "2026-12-14", to: "2026-12-14" });
    expect(short.weeklyActive).toBeNull();
    expect(short.peak).toBeNull();
    expect(short.activePeople).toBe(0);
    expect(short.stickiness).toBe(0);
  });
});

describe("engagementBuckets", () => {
  const people = [{ days: 0 }, { days: 1 }, { days: 2 }, { days: 3 }, { days: 7 }, { days: 9 }];
  it("drops buckets past the range and ends the last one at its length", () => {
    expect(engagementBuckets(people, 7).map((b) => [b.label, b.people])).toEqual([
      ["Not active", 1],
      ["1 day", 1],
      ["2–3 days", 2],
      ["4–7 days", 1],
    ]);
    expect(engagementBuckets(people, 10).map((b) => b.label)).toEqual(["Not active", "1 day", "2–3 days", "4–7 days", "8–10 days"]);
  });
});

describe("departmentAdoption", () => {
  it("puts the highest share first and names a missing department", () => {
    const rows = departmentAdoption([
      { department: "HR", days: 0 },
      { department: "HR", days: 2 },
      { department: "SALES", days: 1 },
      { department: null, days: 0 },
    ]);
    expect(rows.map((r) => [r.department, r.active, r.total])).toEqual([
      ["SALES", 1, 1],
      ["HR", 1, 2],
      ["No department", 0, 1],
    ]);
  });
});

describe("weekdayAverages", () => {
  it("averages each weekday and leaves a weekday out of range empty", () => {
    const rows = weekdayAverages([day("2026-12-07", ["a"]), day("2026-12-14", ["a", "b", "c"])]);
    expect(rows[0]).toEqual({ weekday: "Mon", average: 2, days: 2 });
    expect(rows[1]).toEqual({ weekday: "Tue", average: null, days: 0 });
  });
});

describe("summarizeModuleActions", () => {
  it("ranks modules by total, keeps one with none, and fills every day", () => {
    const s = summarizeModuleActions(
      {
        modules: ["Tasks", "IPAS", "SORs"],
        counts: [
          { module: "Tasks", day: "2026-12-13", actions: 2 },
          { module: "IPAS", day: "2026-12-13", actions: 5 },
          { module: "Tasks", day: "2026-12-14", actions: 1 },
        ],
      },
      { from: "2026-12-12", to: "2026-12-14" },
    );
    expect(s.byModule).toEqual([
      { module: "IPAS", total: 5 },
      { module: "Tasks", total: 3 },
      { module: "SORs", total: 0 },
    ]);
    expect(s.total).toBe(8);
    expect(s.daily.map((d) => [d.day, d.actions])).toEqual([
      ["2026-12-12", 0],
      ["2026-12-13", 7],
      ["2026-12-14", 1],
    ]);
    expect(s.daily[1].byModule).toEqual({ Tasks: 2, IPAS: 5 });
  });
});
