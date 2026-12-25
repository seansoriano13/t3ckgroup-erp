import { describe, it, expect, vi, beforeEach } from "vitest";
import toast from "react-hot-toast";
import { screen, waitFor } from "@testing-library/react";
import { renderWithProviders, setupUser } from "@/test/support";
import { navBetaService } from "@/services/navBetaService";
import { applyBeta, getFilteredNavigationGroups } from "@/constants/navigation";
import BetaTagSettings from "./BetaTagSettings";

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/services/navBetaService", () => ({ navBetaService: { get: vi.fn(), set: vi.fn() } }));

describe("Settings > Beta tags", () => {
  beforeEach(() => {
    navBetaService.get.mockReset().mockResolvedValue({});
    navBetaService.set.mockReset();
  });

  it("marks a menu entry Beta", async () => {
    navBetaService.set.mockResolvedValue({ "workspace.memos": true });
    renderWithProviders(<BetaTagSettings />);
    const memos = await screen.findByRole("switch", { name: "Beta tag on Workspace: Memos" });
    expect(memos).not.toBeChecked();
    await setupUser().click(memos);
    expect(navBetaService.set).toHaveBeenCalledWith("workspace.memos", true);
    await waitFor(() => expect(memos).toBeChecked());
  });

  it("says why when the save is refused, and leaves the switch as it was", async () => {
    navBetaService.set.mockRejectedValue(new Error("Only Super Admins can change Beta tags."));
    renderWithProviders(<BetaTagSettings />);
    const opex = await screen.findByRole("switch", { name: "Beta tag on Finance: OPEX" });
    expect(opex).toBeChecked();
    await setupUser().click(opex);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Only Super Admins can change Beta tags."));
    expect(opex).toBeChecked();
  });
});

describe("applyBeta", () => {
  const groups = () => getFilteredNavigationGroups({ id: "a", accessRights: { super_admin: "full" } });
  const link = (list, key) => list.flatMap((g) => g.links).find((l) => l.key === key);

  it("keeps the code's tags when nothing is saved", () => {
    const list = applyBeta(groups(), {}, "links");
    expect(link(list, "finance.opex").beta).toBe(true);
    expect(link(list, "workspace.memos").beta).toBe(false);
    expect(list.find((g) => g.key === "purchasing").beta).toBe(true);
  });

  it("tags the tabs new in 1.107.0, with a hover that does not talk about purchasing", () => {
    const list = applyBeta(groups(), {}, "links");
    for (const key of ["sales.commissionDashboard", "purchasing.accreditations"]) {
      expect(link(list, key).beta).toBe(true);
      expect(link(list, key).betaHover).toBe("Still being built.");
    }
    // A Super Admin can still take the tag off.
    expect(link(applyBeta(groups(), { "sales.commissionDashboard": false }, "links"), "sales.commissionDashboard").beta).toBe(false);
  });

  it("follows the saved tags, on entries and on a whole group", () => {
    const list = applyBeta(groups(), { "finance.opex": false, "workspace.memos": true, purchasing: false }, "links");
    expect(link(list, "finance.opex").beta).toBe(false);
    expect(link(list, "workspace.memos").beta).toBe(true);
    // A newly marked entry must not talk about purchasing.
    expect(link(list, "workspace.memos").betaHover).toBe("Still being built.");
    expect(list.find((g) => g.key === "purchasing").beta).toBe(false);
  });
});
