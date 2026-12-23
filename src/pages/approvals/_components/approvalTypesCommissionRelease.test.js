import { describe, it, expect, vi } from "vitest";
import { APPROVAL_TYPES, waitingToItem } from "./approvalTypes";
import { NOTIFICATION_TARGETS } from "../../../utils/notificationTargets";

/** A whole Commission Release in the Approval Center, and its notices (#1901). */
describe("Commission Release in the Approval Center", () => {
  const def = APPROVAL_TYPES.commission_release;

  it("is for the Commission Final Approvers only, never a Super Admin or the Commission Management list", () => {
    expect(def.isApprover({ isCommissionFinalApprover: true })).toBe(true);
    expect(def.isApprover({ isSuperAdmin: true })).toBe(false);
    expect(def.isApprover({ isCommissionManagement: true })).toBe(false);
  });

  it("is answered on the release, which it opens", () => {
    const item = waitingToItem({
      approval_id: "a1", type_key: "commission_release", type_label: "Commission Release", record_id: "r1",
      step_key: "approve", step_word: "Approve", ref: "May 2027", title: "May 2027 Commission Release", person_id: "p1", person_name: "Mara",
      opened_at: new Date().toISOString(),
    });
    expect(item).toMatchObject({ id: "commission_release~r1", recordId: "r1", queue: "commissionReleases" });
    expect(def.oneClick).toEqual([]);
    expect(def.answerElsewhere).toEqual(["approve"]);
    expect(def.openPath("r1")).toBe("/sors/commission?tab=releases&release=r1");
  });

  it.each(["NEEDED", "ANSWERED"])("opens the release from its %s notice", (kind) => {
    const navigate = vi.fn();
    NOTIFICATION_TARGETS[`COMMISSION_RELEASE_APPROVAL_${kind}`].target({ notif: { reference_id: "r1" }, navigate });
    expect(navigate).toHaveBeenCalledWith("/sors/commission?tab=releases&release=r1");
  });
});
