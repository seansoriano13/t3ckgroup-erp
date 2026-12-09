import { describe, it, expect, vi } from "vitest";
import { APPROVAL_TYPES, waitingToItem } from "./approvalTypes";
import { NOTIFICATION_TARGETS } from "../../../utils/notificationTargets";

/** The S0 Evaluation approval's entry in the Approval Center registry and its notifications (#1514). */
describe("S0 Evaluation approval in the Approval Center", () => {
  const def = APPROVAL_TYPES.eval_approval;

  it("is for the Evaluation list only", () => {
    expect(def.isApprover({ isOnEvaluationList: true })).toBe(true);
    expect(def.isApprover({ is_on_evaluation_list: true })).toBe(true);
    expect(def.isApprover({ isSuperAdmin: true })).toBe(false);
    expect(def.isApprover({ isRequestApprover: true })).toBe(false);
  });

  it("never answers from the row: the verdict is looked at first", () => {
    expect(def.oneClick).toEqual([]);
    expect(def.labels.approved).toBe("Approve");
  });

  it("shows an engine row as an item, opening the Costing Matrix by route", () => {
    const item = waitingToItem({
      approval_id: "a1", type_key: "eval_approval", type_label: "S0 Evaluation approval", record_id: "r1",
      step_key: "approve", step_word: "Approve", ref: "S0-001", title: "Rescue gear", person_id: "p1", person_name: "Tech",
      opened_at: new Date().toISOString(),
    });
    expect(item).toMatchObject({ id: "eval_approval~r1", recordId: "r1", typeKey: "eval_approval", ref: "S0-001", title: "Rescue gear" });
    expect(def.openPath("r1")).toBe("/costing-matrix/r1");
  });

  it("sends the bell to the Approval Center, and the answer to the sheet", () => {
    const navigate = vi.fn();
    NOTIFICATION_TARGETS.EVALUATION_APPROVAL_NEEDED.target({ notif: { reference_id: "r1" }, navigate });
    expect(navigate).toHaveBeenLastCalledWith("/approvals/all?record=r1");
    NOTIFICATION_TARGETS.EVALUATION_APPROVAL_ANSWERED.target({ notif: { reference_id: "r1" }, navigate });
    expect(navigate).toHaveBeenLastCalledWith("/costing-matrix/r1");
  });
});
