import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { renderWithProviders, setupUser } from "../../test/support";
import DeletedOpportunitiesView from "./DeletedOpportunitiesView";
import { opportunityService } from "../../services/opportunityService";
import toast from "react-hot-toast";

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));
// The confirm toast confirms at once, so the test goes straight to the restore call.
vi.mock("../ui/CustomToast", () => ({
  confirmActionToast: (_title, _description, _label, _type, onConfirm) => onConfirm(),
}));

const ROW = {
  id: "opp-1",
  client_name: "Acme Corp",
  project_title: "CCTV Rollout",
  expected_value: 500000,
  sales_reference: "S01234",
  deal_owner_id: "owner-1",
  deleted_at: "2026-09-01T10:00:00.000Z",
  deleted_by_employee: { id: "deleter-1", name: "Cara Lim", avatar_path: null },
};

vi.mock("../../services/opportunityService", () => ({
  opportunityService: {
    getDeletedOpportunities: vi.fn(async () => [ROW]),
    restoreOpportunity: vi.fn(async () => ({ ...ROW, is_deleted: false })),
    purgeOpportunity: vi.fn(async () => ({ id: ROW.id })),
  },
}));

// The search box lives in the page's toolbar slot; this stands in for it.
function WithSearch(props) {
  const [search, setSearch] = useState("");
  return (
    <>
      <input aria-label="Search register" value={search} onChange={(e) => setSearch(e.target.value)} />
      <DeletedOpportunitiesView {...props} search={search} />
    </>
  );
}

describe("DeletedOpportunitiesView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    opportunityService.getDeletedOpportunities.mockResolvedValue([ROW]);
  });

  it("lists a deleted SOR with who deleted it and when", async () => {
    renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);

    expect(await screen.findByText("Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("Cara Lim")).toBeInTheDocument();
  });

  it("tells two SORs on the same S0 apart by SOR number, with the Sales Reference second", async () => {
    opportunityService.getDeletedOpportunities.mockResolvedValue([
      { ...ROW, id: "a", sor_code: "SOR-101" },
      { ...ROW, id: "b", sor_code: "SOR-102" },
    ]);
    renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);
    const rows = (await screen.findAllByRole("row")).slice(1).map((r) => r.textContent);
    expect(rows[0]).toMatch(/SOR-101\s*S01234/);
    expect(rows[1]).toMatch(/SOR-102\s*S01234/);
  });

  it("searches by client and sorts the matches together", async () => {
    const user = setupUser();
    opportunityService.getDeletedOpportunities.mockResolvedValue([
      ROW,
      { ...ROW, id: "opp-2", client_name: "Beta Ltd", project_title: "Alarm", sales_reference: "S09999", deal_owner: { name: "Dana Ruiz" } },
      { ...ROW, id: "opp-3", client_name: "Acme North", sales_reference: "S05555" },
    ]);
    renderWithProviders(<WithSearch currentUserId="owner-1" isSuperAdmin={false} />);
    await screen.findByText("Beta Ltd");

    await user.type(screen.getByLabelText("Search register"), "acme");
    expect(screen.queryByText("Beta Ltd")).not.toBeInTheDocument();
    expect(screen.getAllByText(/^acme$/i)).toHaveLength(2);

    await user.click(screen.getByText("Company"));
    const rowsText = screen.getAllByRole("row").slice(1).map((r) => r.textContent);
    expect(rowsText).toHaveLength(2);
    expect(rowsText[0]).toContain("Acme Corp");
    await user.click(screen.getByText("Company"));
    expect(screen.getAllByRole("row")[1].textContent).toContain("Acme North");

    await user.clear(screen.getByLabelText("Search register"));
    await user.type(screen.getByLabelText("Search register"), "dana");
    expect(screen.getByText("Beta Ltd")).toBeInTheDocument();
  });

  it("shows an empty state when there is nothing deleted", async () => {
    opportunityService.getDeletedOpportunities.mockResolvedValue([]);

    renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);

    expect(await screen.findByText("Nothing deleted")).toBeInTheDocument();
  });

  it("offers Restore to the SOR's own Deal Owner, but not permanent delete", async () => {
    renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);

    await screen.findByText("Acme Corp");
    expect(screen.getByText("Restore")).toBeInTheDocument();
    expect(screen.queryByText("Delete forever")).not.toBeInTheDocument();
  });

  it("hides Restore from someone who is neither Super Admin nor the Deal Owner", async () => {
    renderWithProviders(<DeletedOpportunitiesView currentUserId="stranger-1" isSuperAdmin={false} />);

    await screen.findByText("Acme Corp");
    expect(screen.queryByText("Restore")).not.toBeInTheDocument();
  });

  it("refreshes the Commission Dashboard after a restore (M3)", async () => {
    const { client } = renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const user = setupUser();

    await user.click(await screen.findByText("Restore"));

    await waitFor(() => expect(opportunityService.restoreOpportunity).toHaveBeenCalled());
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["commissionDashboard"] }));
  });

  it("offers both Restore and permanent delete to a Super Admin", async () => {
    renderWithProviders(<DeletedOpportunitiesView currentUserId="admin-1" isSuperAdmin={true} />);

    await screen.findByText("Acme Corp");
    expect(screen.getByText("Restore")).toBeInTheDocument();
    expect(screen.getByText("Delete forever")).toBeInTheDocument();
  });

  it("requires typing the Sales Reference before permanent delete confirms", async () => {
    const user = setupUser();
    renderWithProviders(<DeletedOpportunitiesView currentUserId="admin-1" isSuperAdmin={true} />);

    await screen.findByText("Acme Corp");
    await user.click(screen.getByText("Delete forever"));

    const confirmButtons = screen.getAllByText("Delete forever");
    const dialogConfirm = confirmButtons[confirmButtons.length - 1];
    expect(dialogConfirm).toBeDisabled();

    const input = screen.getByRole("textbox");
    await user.type(input, "S01234");
    expect(dialogConfirm).not.toBeDisabled();

    await user.click(dialogConfirm);

    await waitFor(() =>
      expect(opportunityService.purgeOpportunity).toHaveBeenCalledWith("opp-1", "S01234", "admin-1"),
    );
  });

  it("shows the refusal when the S0 is taken by another SOR (#819)", async () => {
    const user = setupUser();
    const refusal = 'S01234 is now on SOR "Rope Rescue" (Acme). One S0 per SOR; change one before restoring.';
    opportunityService.restoreOpportunity.mockRejectedValueOnce(new Error(refusal));
    renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);

    await screen.findByText("Acme Corp");
    await user.click(screen.getByText("Restore"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows an error with Retry when the list cannot load", async () => {
    opportunityService.getDeletedOpportunities.mockRejectedValueOnce(new Error("boom"));
    renderWithProviders(<DeletedOpportunitiesView currentUserId="owner-1" isSuperAdmin={false} />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing /)).toBeNull();
    opportunityService.getDeletedOpportunities.mockResolvedValueOnce([ROW]);
    await setupUser().click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Acme Corp")).toBeInTheDocument();
  });
});
