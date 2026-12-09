import { describe, it, expect } from "vitest";
import { APPROVAL_TYPES } from "./approvalTypes";

/** The Group Task approval's entry in the Approval Center registry (#1522). */
describe("Group Task approval in the Approval Center", () => {
  const def = APPROVAL_TYPES.group_task;

  it("is read for everyone, because an Evaluator is any employee a head named", () => {
    // A plain employee: not a head, not HR, not a Super Admin. The engine's own list says who is asked.
    expect(def.isApprover({ id: "e1" })).toBe(true);
    expect(def.isApprover({ id: "e2", isHead: true })).toBe(true);
    expect(def.isApprover(null)).toBe(true);
  });
});
