import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import ReleaseList from "./ReleaseList";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";

const header = { id: "rel-1", kind: "may", year: 2027, status: "draft", coverageStart: "2026-10-01", coverageEnd: "2027-03-31", collectionCutoff: "2027-04-30", cutoffChanges: [], lineCount: 1, waitingCount: 1, approvedCount: 0 };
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

const approval = (approved) => ({
  approval_id: "ap-1",
  type: "commission_line",
  state: approved ? "approved" : "waiting",
  current_step: 1,
  steps: [{ key: "approve", word: "Approve", answers: ["approved"] }],
  can_answer: true,
  answers: [],
});

/** The engine's reads and answers for a line, on top of the commission functions. */
function stubApproval(calls, { approved = false } = {}) {
  stubRpc("approval_for_record", () => approval(approved));
  for (const name of ["approval_answer", "approval_take_back"]) {
    stubRpc(name, (args) => {
      calls.push({ name, args });
      return {};
    });
  }
}

const approvedLine = { ...release.lines[0], approved: { at: "2027-04-03T03:00:00Z", by: { name: "Mara" } } };

function show({ releases = { canSee: true, canManage: true, releases: [header] }, detail = release, path = "/sors/commission?tab=releases" } = {}) {
  const calls = stubCommissionRpc({ releases, release: detail });
  stubApproval(calls, { approved: !!detail.lines[0]?.approved });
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
    // The second read is the follow-up list, which the database leaves empty for them.
    await waitFor(() => expect(calls.length).toBe(2));
    expect(screen.queryByText("Releases")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("lists each release, and offers no second Draft", async () => {
    show();
    expect(await screen.findByText("May 2027")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New release" })).toBeDisabled();
  });

  it("shows each release's cycle and cut-off", async () => {
    const catchUp = { ...header, id: "rel-0", kind: "catch_up", year: 2026, status: "approved", coverageStart: null, coverageEnd: "2026-12-31", collectionCutoff: "2026-12-31" };
    show({ releases: { canSee: true, canManage: true, releases: [header, catchUp] } });
    const may = (await screen.findByText("May 2027")).closest("tr");
    expect(within(may).getByText(/2026 to .*2027/)).toBeInTheDocument();
    expect(within(may).getByText(/Apr.*2027/)).toBeInTheDocument();
    const other = screen.getByText("2026 catch-up").closest("tr");
    expect(within(other).getByText("Any Contract Date")).toBeInTheDocument();
    expect(within(other).getByText(/Dec.*2026/)).toBeInTheDocument();
  });

  it("changes a Draft's cut-off, to no earlier than the end of its cycle", async () => {
    const calls = show({ path: "/sors/commission?release=rel-1" });
    fireEvent.click(await screen.findByRole("button", { name: "Change cut-off" }));
    const dialog = within(screen.getByRole("dialog", { name: "Change the cut-off of May 2027" }));
    const save = dialog.getByRole("button", { name: "Change cut-off" });
    expect(save).toBeDisabled();
    for (const day of ["2027-03-30", ""]) {
      fireEvent.change(dialog.getByLabelText("Cut-off"), { target: { value: day } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(dialog.getByLabelText("Cut-off"), { target: { value: "2027-05-07" } });
    fireEvent.click(save);
    await waitFor(() => expect(sent(calls, "commission_set_release_cutoff")).toEqual({ p_release_id: "rel-1", p_cutoff: "2027-05-07" }));
  });

  it("lists each move of the cut-off", async () => {
    show({ detail: { ...release, cutoffChanges: [{ from: "2027-04-30", to: "2027-05-07", at: "2027-04-28T03:00:00Z", by: { name: "Mara" } }] }, path: "/sors/commission?release=rel-1" });
    expect(await screen.findByText(/Cut-off moved from .*Apr.* to .*May.* by Mara/)).toBeInTheDocument();
  });

  it.each([
    ["a reader who cannot act", { canManage: false }],
    ["an Approved release", { status: "approved", approvedBy: { name: "Mara" }, approvedAt: "2027-05-05T03:00:00Z" }],
    ["the 2026 catch-up", { kind: "catch_up", year: 2026, coverageStart: null, coverageEnd: "2026-12-31", collectionCutoff: "2026-12-31" }],
  ])("offers no cut-off change to %s", async (_who, over) => {
    show({ detail: { ...release, ...over }, path: "/sors/commission?release=rel-1" });
    expect(await screen.findByText(/^Cut-off:/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change cut-off" })).not.toBeInTheDocument();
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

  it("approves a line from its Your move card", async () => {
    const calls = show({ path: "/sors/commission?release=rel-1" });
    await openLine();
    fireEvent.click(await screen.findByRole("button", { name: "Approve line" }));
    await waitFor(() => expect(sent(calls, "approval_answer")).toMatchObject({ p_type: "commission_line", p_record: "line-1", p_answer: "approved" }));
  });

  it("sends the fingerprint of the figures on screen with the approval", async () => {
    const calls = show({ detail: { ...release, lines: [{ ...release.lines[0], fingerprint: "abc123" }] }, path: "/sors/commission?release=rel-1" });
    await openLine();
    fireEvent.click(await screen.findByRole("button", { name: "Approve line" }));
    await waitFor(() => expect(sent(calls, "approval_answer")).toMatchObject({ p_detail: { fingerprint: "abc123" } }));
  });

  it("reads the figures again when the database says they changed", async () => {
    const calls = show({ detail: { ...release, lines: [{ ...release.lines[0], fingerprint: "abc123" }] }, path: "/sors/commission?release=rel-1" });
    stubRpc("approval_answer", () => {
      throw Object.assign(new Error(), { pgrst: { code: "AP409", message: "The figures changed since you looked." } });
    });
    await openLine();
    const reads = () => calls.filter((c) => c.name === "commission_release").length;
    const before = reads();
    fireEvent.click(await screen.findByRole("button", { name: "Approve line" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("says nobody gets an amount before approving a release with no approved line", async () => {
    const calls = show({ detail: { ...release, waitingCount: 0, approvedCount: 0, lines: [release.lines[1]] }, path: "/sors/commission?release=rel-1" });
    fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
    const dialog = screen.getByRole("dialog", { name: "Approve May 2027" });
    expect(within(dialog).getByText(/nobody gets an amount.*cannot be reopened/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve release" }));
    await waitFor(() => expect(sent(calls, "commission_approve_release")).toEqual({ p_release_id: "rel-1" }));
  });

  it("says in a line's history that an adjustment was carried over", async () => {
    const carried = { action: "adjustment_carried", at: "2027-04-01T03:00:01Z", by: { name: "Mara" }, detail: { name: "Dina Owner", percent: 10, setByName: "Sam" }, reason: "Missed quota" };
    show({ detail: { ...release, lines: [{ ...release.lines[0], history: [carried] }] }, path: "/sors/commission?release=rel-1" });
    await openLine();
    expect(screen.getByText(/Dina Owner: 10% off carried over from a held line, set by Sam: Missed quota/)).toBeInTheDocument();
  });

  it("opens the release at the line a link names", async () => {
    const calls = show({ path: "/sors/commission?tab=releases&line=line-1" });
    expect(await screen.findByRole("button", { name: "Approve line" })).toBeInTheDocument();
    expect(sent(calls, "commission_line_release")).toEqual({ p_line_id: "line-1" });
  });

  it("changes an approved line only after its approval is taken back, with a reason", async () => {
    const calls = show({ detail: { ...release, waitingCount: 0, approvedCount: 1, lines: [approvedLine] }, path: "/sors/commission?release=rel-1" });
    await openLine();
    expect(screen.queryByRole("button", { name: "Hold back" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adjust Dina Owner" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Take approval back" }));
    const dialog = screen.getByRole("dialog", { name: /Take approval back/ });
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Wrong" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Take approval back" }));
    await waitFor(() => expect(sent(calls, "approval_take_back")).toEqual({ p_type: "commission_line", p_record: "line-1", p_step: "approve", p_reason: "Wrong" }));
  });

  it("approves the release only when no line is waiting", async () => {
    show({ path: "/sors/commission?release=rel-1" });
    expect(await screen.findByText("Lines waiting for approval: 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve release" })).toBeDisabled();
  });

  it("sends the release approval after a confirm", async () => {
    const calls = show({ detail: { ...release, waitingCount: 0, approvedCount: 1, lines: [approvedLine] }, path: "/sors/commission?release=rel-1" });
    fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
    const dialog = screen.getByRole("dialog", { name: "Approve May 2027" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve release" }));
    await waitFor(() => expect(sent(calls, "commission_approve_release")).toEqual({ p_release_id: "rel-1" }));
  });

  it("shows an Approved release as locked", async () => {
    show({ detail: { ...release, status: "approved", approvedBy: { name: "Mara" }, approvedAt: "2027-04-05T03:00:00Z", lines: [approvedLine] }, path: "/sors/commission?release=rel-1" });
    expect(await screen.findByText(/Approved by Mara.*Nothing on it changes/)).toBeInTheDocument();
    await openLine();
    for (const name of ["Approve release", "Take approval back", "Hold back"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("gives a reader who cannot act no line actions", async () => {
    show({ detail: { ...release, canManage: false }, path: "/sors/commission?release=rel-1" });
    await openLine();
    for (const name of ["Adjust Dina Owner", "Hold back", "Paid outside the app", "Remove adjustment for Dina Owner"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });
});
