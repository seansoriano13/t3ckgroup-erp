import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import ReleaseList from "./ReleaseList";
import * as AuthContext from "../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";

const header = { id: "rel-1", kind: "may", year: 2027, status: "draft", coverageStart: "2026-10-01", coverageEnd: "2027-03-31", collectionCutoff: "2027-04-30", cutoffChanges: [], lineCount: 1, waitingCount: 1, approvedCount: 0 };
const first = { place: 1, employee: { id: "f-1", name: "Fay" }, approved: false, at: null };
const second = { place: 2, employee: { id: "f-2", name: "Gil" }, approved: false, at: null };
const finalApproval = { people: [first, second], canAnswer: false, canTakeBack: false, history: [], fingerprint: "fp-1" };
const release = {
  ...header,
  canManage: true,
  finalApproval,
  charges: [],
  totals: { released: 500, keptByCompany: 111.5, notAssigned: 415.29 },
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
          releaseAmount: 412.23,
          cuts: [
            { key: "kpi", percent: 25, amount: 152.68, reason: "A score of 15. Both Commission Final Approvers agreed to pay 75% of the share.", detail: { score: 15, review: { percent: 75, reason: "Two teams at once" } } },
            { key: "adjustment", percent: 10, amount: 45.8, reason: "Missed quota" },
          ],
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

/** The engine's reads and answers for a line and for the whole release, on top of the commission functions. */
function stubApproval(calls, { approved = false } = {}) {
  // The whole release's own Approval waits; `approved` is the line's.
  stubRpc("approval_for_record", ({ p_type }) => ({ ...approval(approved && p_type === "commission_line"), type: p_type }));
  for (const name of ["approval_answer", "approval_take_back"]) {
    stubRpc(name, (args) => {
      calls.push({ name, args });
      return {};
    });
  }
}

const approvedLine = { ...release.lines[0], approved: { at: "2027-04-03T03:00:00Z", by: { name: "Mara" } } };

const hrUser = { id: "u-hr", name: "Hana", accessRights: { hr: "full" } };
const notRegular = {
  id: "rel-1", kind: "may", year: 2027,
  people: [
    { employee: { id: "e-1", name: "Dina Owner" }, status: "Probationary", removed: false },
    { employee: { id: "e-2", name: "Ben Blank" }, status: null, removed: false },
    { employee: { id: "e-3", name: "Lea Left" }, status: "Regular", removed: true },
  ],
};

function show({ releases = { canSee: true, canManage: true, releases: [header] }, detail = release, path = "/sors/commission?tab=releases", user = { id: "u-1", name: "Rae" }, statuses = null } = {}) {
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user });
  const calls = stubCommissionRpc({ releases, release: detail, notRegular: statuses });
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
const openRelease = "/sors/commission?release=rel-1";
/** The release with every line approved, seen by a Final Approver whose move it is. */
const ready = (extra = {}) => ({ ...release, waitingCount: 0, approvedCount: 1, lines: [approvedLine], finalApproval: { ...finalApproval, canAnswer: true, ...extra } });
const answered = { p_type: "commission_release", p_record: "rel-1", p_step: "approve", p_answer: "approved", p_detail: { fingerprint: "fp-1" } };
/** Presses Approve in the question, once who is not Regular has been read again (#1902). */
const confirmApproval = async (dialog) => {
  const confirm = within(dialog).getByRole("button", { name: "Approve release" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
};
const openLine = async () => fireEvent.click(await screen.findByRole("button", { name: /Acme/ }));

describe("Commission Releases", () => {
  it("shows nothing to someone without the full view", async () => {
    const calls = show({ releases: { canSee: false, canManage: false, releases: [] } });
    // The other reads are the follow-up list and who is not Regular, which the database leaves empty for them.
    await waitFor(() => expect(calls.length).toBe(3));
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
    expect(within(person).getByText("₱412.23")).toBeInTheDocument();
    // Each cut in the order it applies, with its reason and what it takes off.
    const cuts = within(within(person).getByRole("list", { name: "Cuts of Dina Owner" })).getAllByRole("listitem");
    expect(cuts[0]).toHaveTextContent("Before cuts₱610.71");
    expect(cuts[1]).toHaveTextContent("KPI Score 25% off · A score of 15. Both Commission Final Approvers agreed to pay 75% of the share. Reason: Two teams at once−₱152.68");
    expect(cuts[2]).toHaveTextContent(/^10% off · Mara.*Missed quota−₱45\.80$/);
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
    const calls = show({ detail: { ...ready(), approvedCount: 0, lines: [release.lines[1]] }, path: openRelease });
    fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
    const dialog = screen.getByRole("dialog", { name: "Approve May 2027" });
    expect(within(dialog).getByText(/nobody gets an amount/)).toBeInTheDocument();
    await confirmApproval(dialog);
    await waitFor(() => expect(sent(calls, "approval_answer")).toMatchObject(answered));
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
    expect(screen.queryByRole("button", { name: "Approve release" })).not.toBeInTheDocument();
  });

  it("sends the release approval after a confirm", async () => {
    const calls = show({ detail: ready(), path: openRelease });
    fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
    const dialog = screen.getByRole("dialog", { name: "Approve May 2027" });
    await confirmApproval(dialog);
    await waitFor(() => expect(sent(calls, "approval_answer")).toMatchObject(answered));
  });

  it("warns, on the card and in the question, that an early approval closes the release", async () => {
    const note = "The cut-off is Apr 30, 2027. A project collected from now on goes to the next release.";
    show({ detail: ready({ beforeCutoff: true }), path: openRelease });
    fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
    expect(within(screen.getByRole("dialog", { name: "Approve May 2027" })).getByText(note)).toBeInTheDocument();
    expect(screen.getAllByText(note)).toHaveLength(2);
  });

  it("says nothing about the cut-off once it has passed", async () => {
    show({ detail: ready(), path: openRelease });
    await screen.findByRole("button", { name: "Approve release" });
    expect(screen.queryByText(/collected from now on/)).not.toBeInTheDocument();
  });

  it("explains the centavos lost or gained by rounding on hover, and only where there are any", async () => {
    show({ detail: { ...release, totals: { ...release.totals, rounding: -0.01 } }, path: openRelease });
    const total = (await screen.findAllByText("₱500.00")).find((el) => el.tabIndex === 0);
    act(() => total.focus());
    expect(await screen.findByText("Each share is rounded to the centavo, so together they come to ₱0.01 more than the pools.")).toBeInTheDocument();
    expect(screen.getByText("₱111.50")).not.toHaveAttribute("tabindex");
  });

  it("shows who has approved the release, who has not, and what happened before", async () => {
    const history = [
      { action: "final_approved", at: "2027-04-04T03:00:00Z", by: { id: "f-2", name: "Gil" }, detail: {}, reason: null },
      { action: "final_approval_cleared", at: "2027-04-05T03:00:00Z", by: { id: "x", name: "Mara" }, detail: { approvedBy: "f-2", name: "Gil" }, reason: "SOR-001 changed on this release." },
    ];
    show({ detail: ready({ canAnswer: false, people: [{ ...first, approved: true, at: "2027-04-06T03:00:00Z" }, second], history }), path: openRelease });
    const people = within(await screen.findByRole("list", { name: "Final approval" })).getAllByRole("listitem");
    expect(people[0]).toHaveTextContent(/Fay.*Decides first.*Approved/);
    expect(people[1]).toHaveTextContent(/Gil.*Second.*Not approved yet/);
    expect(screen.getByText("Waiting for Gil.")).toBeInTheDocument();
    expect(screen.getByText(/Mara · Gil's approval no longer stands: SOR-001 changed/)).toBeInTheDocument();
    // canManage is the Commission Management list or a Super Admin: neither approves the whole release.
    expect(screen.queryByRole("button", { name: "Approve release" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Take my approval back" })).not.toBeInTheDocument();
  });

  it("says when the second approval makes it final", async () => {
    show({ detail: ready({ people: [{ ...first, approved: true, at: "2027-04-06T03:00:00Z" }, second] }), path: openRelease });
    fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
    expect(screen.getByText(/Yours is the second approval.*cannot be undone/)).toBeInTheDocument();
  });

  it("does not say Done to the second Final Approver while their approval is still needed", async () => {
    show({ detail: ready({ people: [{ ...first, approved: true, at: "2027-04-06T03:00:00Z" }, second] }), path: openRelease });
    stubRpc("approval_for_record", ({ p_type }) => ({
      ...approval(false),
      type: p_type,
      steps: [{ key: "approve", word: "Approve", answers: ["approved"], people_needed: 2 }],
      answers: [{ step: "approve", answer: "approved", by_name: "Fe", at: "2027-04-06T03:00:00Z", cleared_at: null }],
    }));
    const card = within(await screen.findByRole("region", { name: "Your move" }));
    expect(card.getByText("1 of 2 signed")).toBeInTheDocument();
    expect(card.getByText(/Approved by Fe/)).toBeInTheDocument();
    expect(card.queryByText("Done")).not.toBeInTheDocument();
    expect(card.getByRole("button", { name: "Approve release" })).toBeInTheDocument();
  });

  it("says what to set when a Final Approver is missing", async () => {
    show({ detail: ready({ canAnswer: false, people: [first, { ...second, employee: null }] }), path: openRelease });
    expect(await screen.findByText(/Two Commission Final Approvers are needed.*Settings > Approvers/)).toBeInTheDocument();
    expect(screen.getByText("Nobody yet")).toBeInTheDocument();
  });

  it("takes your own approval back with a reason", async () => {
    const calls = show({ detail: ready({ canAnswer: false, canTakeBack: true, people: [{ ...first, approved: true, at: "2027-04-06T03:00:00Z" }, second] }), path: openRelease });
    fireEvent.click(await screen.findByRole("button", { name: "Take my approval back" }));
    const dialog = screen.getByRole("dialog", { name: "Take approval back: May 2027" });
    expect(within(dialog).getByRole("button", { name: "Take my approval back" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: " Wrong one " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Take my approval back" }));
    await waitFor(() => expect(sent(calls, "approval_take_back")).toEqual({ p_type: "commission_release", p_record: "rel-1", p_step: "approve", p_reason: "Wrong one" }));
  });

  it("names the one approver of a release approved before there were two", async () => {
    show({ detail: { ...release, status: "approved", approvedBy: { name: "Mara" }, approvedAt: "2027-04-05T03:00:00Z", lines: [approvedLine], finalApproval: { ...finalApproval, people: [] } }, path: openRelease });
    expect(await screen.findByText(/Approved by Mara on/)).toBeInTheDocument();
  });

  it("shows an Approved release as locked", async () => {
    show({ detail: { ...release, status: "approved", approvedBy: { name: "Gil" }, approvedAt: "2027-04-05T03:00:00Z", lines: [approvedLine] }, path: "/sors/commission?release=rel-1" });
    expect(await screen.findByText(/Approved by Fay and Gil.*Nothing on it changes/)).toBeInTheDocument();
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

describe("what is open before the final approval (#1908)", () => {
  const open = [
    { kind: "kpi_table", text: "The KPI table is not typed yet. A Super Admin types it on the Formula tab." },
    { kind: "kpi_to_type", employee: { id: "e-1", name: "Dina Owner" }, text: "Dina Owner has no KPI Score yet. Fay has to type it." },
    { kind: "negligence_open", opportunityId: "opp-1", text: "A case on SOR-001 is not decided." },
    { kind: "negligence_rate", text: "The Major rate of Operations is not typed yet." },
  ];

  it("lists each thing with the way to settle it, and offers no approval", async () => {
    show({ detail: { ...ready({ canAnswer: false }), open }, path: openRelease });
    const list = within(await screen.findByRole("region", { name: "Before final approval" }));
    for (const { text } of open) expect(list.getByText(text)).toBeInTheDocument();
    for (const link of list.getAllByRole("link", { name: "Formula tab" })) expect(link).toHaveAttribute("href", "/sors/commission?tab=formula");
    expect(list.getAllByRole("link", { name: "Formula tab" })).toHaveLength(2);
    expect(list.getByRole("link", { name: "Open score" })).toHaveAttribute("href", "/sors/commission?tab=scores&cycle=2026-10-01&person=e-1");
    expect(list.getByRole("button", { name: "Open SOR" })).toBeInTheDocument();
    expect(screen.getByText("Still open: 4. See the list above.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve release" })).not.toBeInTheDocument();
  });

  it("is not there when nothing is open", async () => {
    show({ detail: { ...ready(), open: [] }, path: openRelease });
    expect(await screen.findByRole("button", { name: "Approve release" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Before final approval" })).not.toBeInTheDocument();
  });

  it("says that the cuts are not fixed yet on an approved line of a Draft", async () => {
    show({ detail: ready(), path: openRelease });
    await openLine();
    expect(await screen.findByText("Approved. Its shares are fixed. The cuts are fixed when the whole release is approved.")).toBeInTheDocument();
  });
});

describe("what is taken for a case decided after payment (#1910)", () => {
  const charge = { caseId: "c-1", opportunityId: "opp-0", sorNo: "SOR-000", paidOn: { kind: "november", year: 2026 }, employee: { id: "e-1", name: "Dina Owner" }, percent: 40, reason: "Major case, for Oct 3, 2026: Two crates fell.", amount: 150, taken: 100, dropped: 50 };

  it("has its own list with who, which SOR and why, and is in the totals of the release", async () => {
    show({ detail: { ...release, charges: [charge], totals: { released: 400, keptByCompany: 211.5, notAssigned: 415.29 } }, path: openRelease });
    const row = within(within(await screen.findByRole("region", { name: "Taken for earlier SORs" })).getByRole("listitem", { name: "Dina Owner" }));
    expect(row.getByText("Negligence Case on SOR-000")).toBeInTheDocument();
    expect(row.getByText("40% off what they were paid for it on the November 2026 release. Major case, for Oct 3, 2026: Two crates fell.")).toBeInTheDocument();
    expect(row.getByText("−₱100.00")).toBeInTheDocument();
    expect(row.getByText(/The other ₱50.00 is dropped/)).toBeInTheDocument();
    expect(screen.getByText("₱400.00")).toBeInTheDocument();
    expect(screen.getByText("₱211.50")).toBeInTheDocument();
  });

  it("is not there when a release takes nothing", async () => {
    show({ path: openRelease });
    await openLine();
    expect(screen.queryByRole("region", { name: "Taken for earlier SORs" })).not.toBeInTheDocument();
  });
});

describe("who is not Regular (#1902)", () => {
  const item = (name) => within(screen.getByRole("region", { name: "Not Regular" })).getByRole("listitem", { name });

  it("gives HR names and statuses on the Releases tab, each with a link to the employee record", async () => {
    show({ releases: { canSee: false, canManage: false, releases: [] }, user: hrUser, statuses: notRegular });
    expect(await screen.findByText("Not paid from May 2027 unless they are Regular when it is approved.")).toBeInTheDocument();
    expect(within(item("Dina Owner")).getByText("Probationary")).toBeInTheDocument();
    expect(within(item("Dina Owner")).getByRole("link", { name: "Dina Owner" })).toHaveAttribute("href", "/hr/management?employee=e-1");
    expect(within(item("Ben Blank")).getByText("No status")).toBeInTheDocument();
    // A deleted employee has no record to open.
    expect(within(item("Lea Left")).getByText("Former employee")).toBeInTheDocument();
    expect(within(item("Lea Left")).queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
  });

  it("shows the list inside the Draft and warns beside each person, with their share still there", async () => {
    show({ path: openRelease, statuses: notRegular });
    expect(await screen.findByRole("region", { name: "Not Regular" })).toBeInTheDocument();
    // Someone who cannot open HR Management gets no link.
    expect(within(item("Dina Owner")).queryByRole("link")).not.toBeInTheDocument();
    await openLine();
    const person = screen.getAllByRole("listitem", { name: "Dina Owner" }).at(-1);
    expect(within(person).getByText("Probationary. Not paid unless they are Regular when the release is approved.")).toBeInTheDocument();
    expect(within(person).getByText("₱412.23")).toBeInTheDocument();
  });

  it("shows nothing when everyone is Regular", async () => {
    show({ path: openRelease, statuses: { ...notRegular, people: [] } });
    await openLine();
    expect(screen.queryByRole("region", { name: "Not Regular" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Not paid unless/)).not.toBeInTheDocument();
  });

  it("reads the list again before a Final Approver answers", async () => {
    show({ detail: ready(), path: openRelease, statuses: { ...notRegular, people: [] } });
    const approve = await screen.findByRole("button", { name: "Approve release" });
    // HR changed a status after the page opened.
    stubRpc("commission_draft_not_regular", () => ({ ...notRegular, people: notRegular.people.slice(0, 2) }));
    fireEvent.click(approve);
    const dialog = screen.getByRole("dialog", { name: "Approve May 2027" });
    expect(within(dialog).getByRole("button", { name: "Approve release" })).toBeDisabled();
    expect(await within(dialog).findByText(/the company keeps their share: Dina Owner \(Probationary\), Ben Blank \(No status\)/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Approve release" })).toBeEnabled();
  });

  it("says on an Approved line what the company kept, and on which day", async () => {
    const [dina] = release.lines[0].people;
    const line = { ...approvedLine, regularOn: "2027-05-05", people: [{ ...dina, releaseAmount: 0, notRegular: { status: "Probationary", removed: false, keptAmount: 412.23 }, cuts: [...dina.cuts, { key: "not_regular", amount: 412.23, reason: "Not a Regular employee when the release was approved" }] }] };
    const calls = show({ detail: { ...release, status: "approved", approvedAt: "2027-05-05T03:00:00Z", lines: [line] }, path: openRelease, statuses: notRegular });
    await openLine();
    const person = screen.getByRole("listitem", { name: "Dina Owner" });
    expect(within(person).getByText(/Kept by the company: not Regular on .*May.*2027 \(₱412\.23\)/)).toBeInTheDocument();
    expect(within(person).getByText("₱0.00")).toBeInTheDocument();
    expect(within(person).queryByText(/Not paid unless/)).not.toBeInTheDocument();
    expect(sent(calls, "commission_draft_not_regular")).toBeUndefined();
  });
});
