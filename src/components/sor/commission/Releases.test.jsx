import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import ReleaseList from "./ReleaseList";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";

const header = { id: "rel-1", kind: "may", year: 2027, status: "draft", coverageStart: "2026-10-01", coverageEnd: "2027-03-31", lineCount: 1 };
const release = {
  ...header,
  canManage: true,
  lines: [
    {
      id: "line-1",
      status: "in_release",
      opportunityId: "opp-1",
      sorNo: "SOR-001",
      projectTitle: "Ropes",
      clientName: "Acme",
      contractDate: "2026-11-02",
      collectedOn: "2027-01-05",
      contractValue: 125000,
      commissionableRevenue: 102678.57,
      commissionPool: 1026.79,
      releaseAmount: 500,
      keptByCompany: 111.5,
      unassignedAmount: 415.29,
      people: [
        {
          employee: { id: "e-1", name: "Dina Owner" },
          parts: [
            { role: "deal_owner", percent: 80, amount: 410.71 },
            { department: "Operations", position: "Driver", positionPercent: 100, percent: 100, amount: 200 },
          ],
          amount: 610.71,
          releaseAmount: 499.21,
          adjustment: { percent: 10, reason: "Missed quota", at: "2027-04-02T03:00:00Z", by: { name: "Mara" } },
        },
      ],
      history: [{ action: "joined", at: "2027-04-01T03:00:00Z", by: { name: "Mara" }, detail: {}, reason: null }],
    },
    { id: "line-2", status: "held_back", opportunityId: "opp-2", sorNo: "SOR-002", projectTitle: "Nets", clientName: "Bravo", reason: "Papers missing", actedBy: { name: "Mara" }, actedAt: "2027-04-02T03:00:00Z", history: [] },
  ],
};

function show({ releases = { canSee: true, canManage: true, releases: [header] }, detail = release, path = "/sors/commission?tab=releases" } = {}) {
  const calls = stubCommissionRpc({ releases, release: detail });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ReleaseList />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}
const sent = (calls, name) => calls.find((c) => c.name === name)?.args;
const openLine = async () => fireEvent.click(await screen.findByRole("button", { name: /Acme/ }));

describe("Commission Releases", () => {
  it("shows nothing to someone without the full view", async () => {
    const calls = show({ releases: { canSee: false, canManage: false, releases: [] } });
    await waitFor(() => expect(calls.length).toBe(1));
    expect(screen.queryByText("Releases")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("lists each release, and offers no second Draft", async () => {
    show();
    expect(await screen.findByText("May 2027")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New release" })).toBeDisabled();
  });

  it("makes a release", async () => {
    const calls = show({ releases: { canSee: true, canManage: true, releases: [] } });
    fireEvent.click(await screen.findByRole("button", { name: "New release" }));
    fireEvent.click(screen.getByRole("button", { name: "November" }));
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "2027" } });
    fireEvent.click(screen.getByRole("button", { name: "Make draft" }));
    await waitFor(() => expect(sent(calls, "commission_create_release")).toEqual({ p_kind: "november", p_year: 2027 }));
  });

  it("shows a line's figures, every share and the part kept by the company", async () => {
    show({ path: "/sors/commission?tab=releases&release=rel-1" });
    await openLine();
    const person = screen.getByRole("listitem", { name: "Dina Owner" });
    expect(within(person).getByText(/Deal Owner 80%/)).toBeInTheDocument();
    expect(within(person).getByText(/Driver 100%/)).toBeInTheDocument();
    expect(within(person).getByText("₱499.21")).toBeInTheDocument();
    expect(within(person).getByText(/10% off · Mara.*Missed quota/)).toBeInTheDocument();
    expect(screen.getAllByText("₱111.50").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Kept by company").length).toBeGreaterThan(0);
  });

  it("adjusts and removes an adjustment only with a reason", async () => {
    const calls = show({ path: "/sors/commission?release=rel-1" });
    await openLine();
    fireEvent.click(screen.getByRole("button", { name: "Adjust Dina Owner" }));
    const save = screen.getByRole("button", { name: "Save adjustment" });
    fireEvent.change(screen.getByLabelText("Percent taken off"), { target: { value: "25" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Penalty" } });
    fireEvent.click(save);
    await waitFor(() => expect(sent(calls, "commission_set_adjustment")).toEqual({ p_line_id: "line-1", p_employee_id: "e-1", p_percent: 25, p_reason: "Penalty" }));

    calls.length = 0;
    fireEvent.click(await screen.findByRole("button", { name: "Remove adjustment for Dina Owner" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Cleared" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove adjustment" }));
    await waitFor(() => expect(sent(calls, "commission_set_adjustment")).toMatchObject({ p_percent: null, p_reason: "Cleared" }));
  });

  it.each([
    ["Hold back", "held_back"],
    ["Paid outside the app", "paid_outside"],
  ])("sends %s with its reason", async (label, how) => {
    const calls = show({ path: "/sors/commission?release=rel-1" });
    await openLine();
    fireEvent.click(screen.getByRole("button", { name: label }));
    const dialog = screen.getByRole("dialog", { name: new RegExp(label) });
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Why" } });
    fireEvent.click(within(dialog).getByRole("button", { name: label }));
    await waitFor(() => expect(sent(calls, "commission_set_line_aside")).toEqual({ p_line_id: "line-1", p_how: how, p_reason: "Why" }));
  });

  it("keeps a held-back line on record with its reason", async () => {
    show({ path: "/sors/commission?release=rel-1" });
    fireEvent.click(await screen.findByRole("button", { name: /^Held back/ }));
    expect(screen.getByRole("button", { name: /Bravo/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Bravo/ }));
    expect(screen.getByText(/Held back by Mara.*Papers missing/)).toBeInTheDocument();
  });

  it("gives a reader who cannot act no line actions", async () => {
    show({ detail: { ...release, canManage: false }, path: "/sors/commission?release=rel-1" });
    await openLine();
    for (const name of ["Adjust Dina Owner", "Hold back", "Paid outside the app", "Remove adjustment for Dina Owner"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });
});
