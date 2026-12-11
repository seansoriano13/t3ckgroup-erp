import { describe, it, expect } from "vitest";
import { getDueCountdown, dueToneClass, dueDateInputValue, dueDateFromInput } from "./dueCountdown";

const now = new Date("2026-10-28T08:00:00Z");

describe("getDueCountdown", () => {
  it("returns null without a due date", () => {
    expect(getDueCountdown(null, now)).toBeNull();
    expect(getDueCountdown("nope", now)).toBeNull();
  });
  it("shows days left", () => {
    expect(getDueCountdown("2026-11-02T08:00:00Z", now)).toEqual({ label: "5 days left", overdue: false, tone: "muted" });
    expect(getDueCountdown("2026-10-29T09:00:00Z", now)).toEqual({ label: "1 day left", overdue: false, tone: "muted" });
  });
  it("shows hours under a day", () => {
    expect(getDueCountdown("2026-10-28T13:00:00Z", now)).toEqual({ label: "5 hours left", overdue: false, tone: "soon" });
    expect(getDueCountdown("2026-10-28T08:10:00Z", now)).toEqual({ label: "1 hour left", overdue: false, tone: "soon" });
  });
  it("shows overdue by days", () => {
    expect(getDueCountdown("2026-10-25T08:00:00Z", now)).toEqual({ label: "Overdue by 3 days", overdue: true, tone: "overdue" });
    expect(getDueCountdown("2026-10-28T07:00:00Z", now)).toEqual({ label: "Overdue by 1 day", overdue: true, tone: "overdue" });
  });
});

describe("dueToneClass", () => {
  it("is amber when due soon, light red when overdue, muted otherwise, never bold", () => {
    const soon = dueToneClass(getDueCountdown("2026-10-28T13:00:00Z", now).tone);
    const late = dueToneClass(getDueCountdown("2026-10-25T08:00:00Z", now).tone);
    const far = dueToneClass(getDueCountdown("2026-11-02T08:00:00Z", now).tone);
    expect(soon).toContain("amber");
    expect(late).toContain("red");
    expect(far).toContain("muted");
    for (const c of [soon, late, far]) expect(c).not.toMatch(/bold|semibold/);
  });
});

describe("dueDateInputValue", () => {
  it("gives the Manila calendar day", () => {
    expect(dueDateInputValue("2026-12-05T09:00:00Z")).toBe("2026-12-05");
    // 17:30 UTC is 01:30 the next day in Manila.
    expect(dueDateInputValue("2026-12-05T17:30:00Z")).toBe("2026-12-06");
  });

  it("is blank for no or a bad date", () => {
    expect(dueDateInputValue(null)).toBe("");
    expect(dueDateInputValue("nope")).toBe("");
  });
});

describe("dueDateFromInput", () => {
  it("keeps the Manila time of day", () => {
    expect(dueDateFromInput("2026-12-07", "2026-12-05T09:00:00Z")).toBe("2026-12-07T17:00:00+08:00");
  });
  it("uses the end of the Manila day when there was no time", () => {
    expect(dueDateFromInput("2026-12-07", null)).toBe("2026-12-07T23:59:00+08:00");
  });
  it("is null for a cleared box", () => {
    expect(dueDateFromInput("", "2026-12-05T09:00:00Z")).toBeNull();
  });
});
