import { describe, it, expect } from "vitest";
import { timeOffApprovalOf } from "./timeOffApproval";

describe("timeOffApprovalOf", () => {
  it("names the leave group for a leave and the row for overtime and undertime", () => {
    expect(timeOffApprovalOf({ type: "SIL", leave_group_id: "g1", id: "r1" })).toEqual({ type: "sil_leave", recordId: "g1" });
    expect(timeOffApprovalOf({ type: "OFFSET", leave_group_id: "g2" })).toEqual({ type: "offset_leave", recordId: "g2" });
    expect(timeOffApprovalOf({ type: "OVERTIME", id: "r2" })).toEqual({ type: "overtime", recordId: "r2" });
    expect(timeOffApprovalOf({ type: "UNDERTIME", id: "r3" })).toEqual({ type: "undertime", recordId: "r3" });
  });
  it("has none for a leave without a group", () => {
    expect(timeOffApprovalOf({ type: "LWOP", id: "r1" })).toBeNull();
    expect(timeOffApprovalOf(null)).toBeNull();
  });
});
