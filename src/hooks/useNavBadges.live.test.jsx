import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHookWithQuery } from "../test/support";
import { useNavBadges } from "./useNavBadges";
import { taskService } from "../services/taskService";
import { approvalService } from "../services/approvalService";

vi.mock("../services/taskService", () => ({ taskService: { getApprovalCandidates: vi.fn() } }));
vi.mock("../services/headApprovalService", () => ({ headApprovalService: { getPendingForHead: vi.fn().mockResolvedValue([]) } }));
vi.mock("../services/meetingRequestService", async (original) => ({
  ...(await original()),
  meetingRequestService: { countPendingForApprover: vi.fn().mockResolvedValue(7) } }));
vi.mock("../services/purchaseRequestService", () => ({ purchaseRequestService: { listApprovalQueue: vi.fn().mockResolvedValue([]) } }));
vi.mock("../services/approvalService", () => ({ approvalService: { mode: vi.fn(), waitingForMe: vi.fn() } }));
vi.mock("./useMeetingRealtime", () => ({ useMeetingRealtime: vi.fn() }));
vi.mock("../lib/supabase", () => ({ supabase: { from: vi.fn() } }));

const boss = { id: "sa", isSuperAdmin: true, isRequestApprover: true };
const row = (type_key, record_id, asked) => ({ type_key, record_id, asked });

// Once the types went Live every page lost its chip and All counted the whole company (391 for a Super Admin).
describe("useNavBadges with the approval types Live", () => {
  beforeEach(() => {
    approvalService.mode.mockResolvedValue("live");
    taskService.getApprovalCandidates.mockResolvedValue([
      { id: "t1", status: "AWAITING APPROVAL", reportedTo: "sa", loggedById: "e1" },
      { id: "t2", status: "AWAITING APPROVAL", reportedTo: "other", loggedById: "e2" },
    ]);
    approvalService.waitingForMe.mockResolvedValue([
      row("task", "t1", true),
      row("task", "t2", false),
      row("sil_leave", "l1", true),
      row("overtime", "o1", true),
      row("activity", "a1", true),
      row("request_approval", "r1", true),
      row("group_task", "g1", false),
    ]);
  });

  it("keeps each page's chip, and All counts only what is asked of me", async () => {
    const { result } = renderHookWithQuery(() => useNavBadges(boss));
    await vi.waitFor(() =>
      expect(result.current).toMatchObject({
        taskApprovals: 1,
        leaveApprovals: 2,
        meetingApprovals: 1,
        purchaseRequestApprovals: 1,
        allApprovals: 5,
        allApprovalsVisible: true,
      }),
    );
  });

  it("counts a row from a database that does not say who was asked", async () => {
    approvalService.waitingForMe.mockResolvedValue([row("overtime", "o1", undefined)]);
    const { result } = renderHookWithQuery(() => useNavBadges(boss));
    await vi.waitFor(() => expect(result.current.allApprovals).toBe(1));
  });
});
