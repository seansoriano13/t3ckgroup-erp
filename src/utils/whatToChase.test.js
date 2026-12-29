import { describe, expect, it } from "vitest";
import { chase, reportStatus, reportTasks } from "./whatToChase";

const now = new Date("2026-12-22T10:00:00+08:00");
const past = "2026-12-11T17:00:00+08:00";

let seq = 0;
const task = (o = {}) => ({
  id: `t${seq++}`,
  status: "AWAITING APPROVAL",
  createdAt: "2026-12-20T09:00:00+08:00",
  loggedById: "u1",
  loggedByName: "Ana",
  creator: { department: "OPERATIONS", sub_department: "WAREHOUSE" },
  ...o,
});
const team = (name) => ({ department: "OPERATIONS", sub_department: name });

describe("chase", () => {
  it("counts a head over the whole department as having no sub-department", () => {
    const { lines } = chase([task({ creator: team("ALL") }), task({ creator: team(null) })], { now });
    expect(lines.map((l) => [l.name, l.count, l.filter.subDepartment])).toEqual([["OPERATIONS", 2, "NONE"]]);
  });

  it("puts every counted task in exactly one of the six totals", () => {
    const tasks = [
      task({ status: "INCOMPLETE" }),
      task({ status: "INCOMPLETE", endAt: past }),
      task({ status: "AWAITING APPROVAL" }),
      task({ status: "NOT APPROVED" }),
      task({ status: "COMPLETED", hrVerified: false }),
      task({ status: "COMPLETED", hrVerified: true }),
      task({ status: "CANCELLED" }),
      task({ status: "ON_HOLD" }),
    ];
    const { totals, total } = chase(tasks, { now });
    expect(totals).toEqual({ incomplete: 1, overdue: 1, awaiting: 1, returned: 1, pendingHr: 1, verified: 1 });
    expect(total).toBe(6);
    expect(Object.values(totals).reduce((a, b) => a + b)).toBe(total);
    expect(reportStatus(tasks[6], now)).toBeNull();
  });

  it("orders lines by the oldest task, then the bigger count", () => {
    const { lines } = chase(
      [
        task({ creator: team("A"), createdAt: "2026-12-12T09:00:00+08:00" }),
        task({ creator: team("B"), createdAt: "2026-12-01T09:00:00+08:00" }),
        task({ creator: team("C"), createdAt: "2026-12-12T09:00:00+08:00" }),
        task({ creator: team("C"), createdAt: "2026-12-21T09:00:00+08:00" }),
      ],
      { now },
    );
    expect(lines.map((l) => [l.name, l.days, l.count])).toEqual([
      ["B", 21, 1],
      ["C", 10, 2],
      ["A", 10, 1],
    ]);
  });

  it("keeps a team's overdue and waiting tasks on their own lines", () => {
    const { lines } = chase([task(), task({ status: "INCOMPLETE", endAt: past })], { now });
    expect(lines.map((l) => l.status).sort()).toEqual(["awaiting", "overdue"]);
  });

  it("counts days by the Manila calendar", () => {
    // 11:30pm Manila on the 21st is one day ago, though only 10.5 hours.
    const { lines } = chase([task({ createdAt: "2026-12-21T23:30:00+08:00" })], { now });
    expect(lines[0].days).toBe(1);
  });

  it("shows seven lines and counts the rest by task and team", () => {
    const tasks = "ABCDEFGHI".split("").map((n) => task({ creator: team(n) }));
    tasks.push(task({ creator: team("I") }), task({ creator: team("I"), status: "INCOMPLETE", endAt: past }));
    const { lines, more } = chase(tasks, { now });
    expect(lines).toHaveLength(7);
    expect(lines[0].name).toBe("I");
    // 11 tasks, 10 lines: I waiting (2) is first, so G, H and I overdue are left.
    expect(more).toEqual({ tasks: 3, groups: 3 });
  });

  it("groups by person for a head", () => {
    const { lines } = chase([task(), task({ loggedById: "u2", loggedByName: "Ben" }), task()], { by: "person", now });
    expect(lines.map((l) => [l.name, l.count, l.filter.employee])).toEqual([
      ["Ana", 2, "u1"],
      ["Ben", 1, "u2"],
    ]);
  });

  it("names a team by its department when it has no sub-department", () => {
    const { lines } = chase([task({ creator: { department: "SALES" } })], { now });
    expect(lines[0]).toMatchObject({ name: "SALES", filter: { department: "SALES", subDepartment: "NONE" } });
  });
});

describe("reportTasks", () => {
  const range = { from: "2026-12-01", to: "2027-01-01" };

  it("gives a head their team without their own tasks, in the picked month", () => {
    const head = { id: "h", isHead: true, department: "OPERATIONS", subDepartment: "WAREHOUSE" };
    const mine = task({ loggedById: "h" });
    const theirs = task();
    const elsewhere = task({ creator: team("DRIVERS") });
    const older = task({ createdAt: "2026-11-30T09:00:00+08:00" });
    expect(reportTasks([mine, theirs, elsewhere, older], head, range)).toEqual([theirs]);
  });

  it("leaves out Super Admins and management for HR", () => {
    const hr = { id: "x", accessRights: { hr: "full" } };
    const counted = task();
    const admin = task({ creator: { department: "EXECUTIVE", accessRights: { super_admin: "full" } } });
    const boss = task({ creator: { department: "MANAGEMENT" } });
    expect(reportTasks([counted, admin, boss], hr, range)).toEqual([counted]);
  });
});
