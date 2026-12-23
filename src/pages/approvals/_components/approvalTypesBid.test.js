import { describe, it, expect, vi } from "vitest";
import { APPROVAL_TYPES, waitingToItem } from "./approvalTypes";
import { NOTIFICATION_TARGETS } from "../../../utils/notificationTargets";

/** The Bid Decision's entry in the Approval Center registry and its notifications (#1516). */
describe("Bid Decision in the Approval Center", () => {
  const def = APPROVAL_TYPES.bid_decision;

  it("is for the decider list and Super Admins only", () => {
    expect(def.isApprover({ isFinalAcquire: true })).toBe(true);
    expect(def.isApprover({ is_final_acquire: true })).toBe(true);
    expect(def.isApprover({ accessRights: { super_admin: "full" } })).toBe(true);
    expect(def.isApprover({ isOnEvaluationList: true })).toBe(false);
    expect(def.isApprover({ isRequestApprover: true })).toBe(false);
  });

  it("never answers from the Approval Center: the decision is taken on the Costing Matrix", () => {
    expect(def.oneClick).toEqual([]);
    expect(def.answerElsewhere).toEqual(["decide"]);
    expect(def.labels).toEqual({ approved: "Go", declined: "No-go", returned: "Revise" });
  });

  it("shows an engine row as an item, opening the Costing Matrix by route", () => {
    const item = waitingToItem({
      approval_id: "a1", type_key: "bid_decision", type_label: "Bid Decision", record_id: "r1",
      step_key: "decide", step_word: "Decide", ref: "S0-001", title: "Rescue gear", person_id: "p1", person_name: "Owner",
      opened_at: new Date().toISOString(),
    });
    expect(item).toMatchObject({ id: "bid_decision~r1", recordId: "r1", typeKey: "bid_decision", queue: "bidDecisions", ref: "S0-001", title: "Rescue gear" });
    expect(def.openPath("r1")).toBe("/costing-matrix/r1");
  });

  it("sends the bell to the Approval Center, and the answer to the sheet", () => {
    const navigate = vi.fn();
    NOTIFICATION_TARGETS.BID_DECISION_APPROVAL_NEEDED.target({ notif: { reference_id: "r1" }, navigate });
    expect(navigate).toHaveBeenLastCalledWith("/approvals/all?record=r1");
    NOTIFICATION_TARGETS.BID_DECISION_APPROVAL_ANSWERED.target({ notif: { reference_id: "r1" }, navigate });
    expect(navigate).toHaveBeenLastCalledWith("/costing-matrix/r1");
  });
});
