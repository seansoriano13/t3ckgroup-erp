import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHookWithQuery } from "../test/support";
import { NAV_BADGE_STALE_MS, useNavBadges } from "./useNavBadges";
import { ipasService } from "../services/ipasService";
import { opportunityService } from "../services/opportunityService";
import { approvalService } from "../services/approvalService";
import { act } from "@testing-library/react";
import { QueryClient, focusManager } from "@tanstack/react-query";

vi.mock("../services/ipasService", () => ({
  ipasService: {
    list: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../services/opportunityService", () => ({
  opportunityService: {
    countMyOpenSors: vi.fn().mockResolvedValue(0),
    getTryAgainDue: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../services/approvalService", () => ({
  approvalService: {
    waitingForMe: vi.fn().mockResolvedValue([]),
  },
}));

const waiting = (type_key, record_id) => ({ type_key, record_id, approval_id: `a-${record_id}` });

describe("useNavBadges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvalService.waitingForMe.mockResolvedValue([]);
    opportunityService.countMyOpenSors.mockResolvedValue(0);
  });

  it("returns 0 for all badges when user is standard employee", () => {
    const { result } = renderHookWithQuery(() => useNavBadges({ id: "u1" }));

    // My SORs is not role-gated — anyone can be called into a deal (ADR 0021) — so it is present for a
    // standard employee and zero until one is.
    expect(result.current).toEqual({
      // Nothing has arrived on the first render, so the zeros are not yet a count.
      isCounted: false,
      taskApprovals: 0,
      allApprovals: 0,
      allApprovalsVisible: false,
      purchaseRequestApprovals: 0,
      leaveApprovals: 0,
      meetingApprovals: 0,
      ipasSignoffs: 0,
      ipasForPayment: 0,
      mySors: 0,
      sorsToTryAgain: 0,
    });
  });

  it("counts everything waiting for me in the approval engine, the All page's own list (#1529)", async () => {
    approvalService.waitingForMe.mockResolvedValue([waiting("task", "t1"), waiting("request_approval", "r1"), waiting("activity", "m1")]);
    const { result } = renderHookWithQuery(() => useNavBadges({ id: "head-1", isHead: true }));
    await vi.waitFor(() => expect(result.current.allApprovals).toBe(3));
    expect(result.current.allApprovalsVisible).toBe(true);
  });

  it("shows All to someone on an approver list even with nothing waiting", async () => {
    const { result } = renderHookWithQuery(() => useNavBadges({ id: "grace", isRequestApprover: true }));
    await vi.waitFor(() => expect(approvalService.waitingForMe).toHaveBeenCalled());
    expect(result.current.allApprovals).toBe(0);
    expect(result.current.allApprovalsVisible).toBe(true);
  });

  it("counts the IPAS that are For payment for a Payer only, and doesn't ask anyone else", async () => {
    ipasService.list.mockResolvedValue([
      { id: "a", payment_ask: { amount: 10 } },
      { id: "b", payment_ask: null },
      { id: "c", payment_ask: { amount: 5 } },
    ]);
    const gm = renderHookWithQuery(() => useNavBadges({ id: "gm", isIpasApprover: true, isIpasPayer: true }));
    await vi.waitFor(() => expect(gm.result.current.ipasForPayment).toBe(2));

    ipasService.list.mockClear();
    const reader = renderHookWithQuery(() => useNavBadges({ id: "reader", isIpasApprover: true }));
    expect(reader.result.current.ipasForPayment).toBe(0);
    expect(ipasService.list).not.toHaveBeenCalled();

    ipasService.list.mockClear();
    const other = renderHookWithQuery(() => useNavBadges({ id: "plain" }));
    expect(other.result.current.ipasForPayment).toBe(0);
    expect(ipasService.list).not.toHaveBeenCalled();
  });

  // Hotfix 2026-12-09: every tab return re-read the counts after 30 s, a burst that helped run prod out of
  // memory. The app refetches on focus.
  describe("on a tab return", () => {
    const focusClient = () =>
      new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } } });
    // Let the first read finish, so the tab return is not folded into it.
    const settled = () => new Promise((r) => setTimeout(r, 20));
    const returnToTab = () =>
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });

    it("does not read the counts again a minute later", async () => {
      renderHookWithQuery(() => useNavBadges({ id: "hr1", accessRights: { hr: "full" } }), { client: focusClient() });
      await vi.waitFor(() => expect(opportunityService.countMyOpenSors).toHaveBeenCalledTimes(1));
      await settled();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 1000);
      returnToTab();
      await new Promise((r) => setTimeout(r, 20));

      expect(opportunityService.countMyOpenSors).toHaveBeenCalledTimes(1);
      focusManager.setFocused(undefined);
    });

    it("reads them again once they are five minutes old", async () => {
      renderHookWithQuery(() => useNavBadges({ id: "hr1", accessRights: { hr: "full" } }), { client: focusClient() });
      await vi.waitFor(() => expect(opportunityService.countMyOpenSors).toHaveBeenCalledTimes(1));
      await settled();

      vi.spyOn(Date, "now").mockReturnValue(Date.now() + NAV_BADGE_STALE_MS + 1000);
      returnToTab();

      await vi.waitFor(() => expect(opportunityService.countMyOpenSors).toHaveBeenCalledTimes(2));
      focusManager.setFocused(undefined);
    });
  });
});
