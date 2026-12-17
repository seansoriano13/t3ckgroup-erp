/**
 * #1675 (spec #1672): the detail panel shows the entry's status as the header's badge, not as a row, and pins its
 * actions to the footer.
 */
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render } from "@/test/support";
import EntryDetail from "./EntryDetail";
import { entryStatus } from "./entryStatus.js";

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "me", name: "Dana Reyes" }, isAuthLoading: false }),
}));

const offset = (over = {}) => ({
  kind: "OFFSET",
  id: "o1",
  group_id: "g1",
  starts_at: "2099-10-30T01:00:00Z",
  ends_at: "2099-10-30T09:00:00Z",
  all_day: false,
  manila_date: "2099-10-30",
  employee: { id: "me", name: "Dana Reyes", department: "SALES", avatar: null },
  status: "APPROVED",
  hours: 8,
  venue: null,
  title: "Offset",
  details: {},
  ...over,
});

const activity = (over = {}) =>
  offset({
    kind: "MEETING",
    id: "m1",
    title: "TEST detail activity",
    status: "PENDING",
    details: { activity_type: "ADMIN_TASK", purpose: "TEST detail activity", stage: "PENDING_HR", facilitator: { id: "me", name: "Dana Reyes" }, participants: [] },
    ...over,
  });

describe("entryStatus", () => {
  it("reads an Activity's stage, Time Off's own status, and nothing for an SOR date", () => {
    expect(entryStatus(activity())).toEqual({ status: "PENDING_HR", label: "Waiting for HR", theme: "amber" });
    expect(entryStatus(offset())).toEqual({ status: "APPROVED", label: "Approved" });
    expect(entryStatus({ kind: "SOR_DATE", status: "APPROVED" })).toBeNull();
  });
});

describe("EntryDetail header and footer", () => {
  it("shows an Activity's status once, as the header badge", async () => {
    render(<EntryDetail entry={activity()} onClose={() => {}} entries={[]} viewerId="me" />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText("Waiting for HR")).toHaveLength(1);
    // The "Status" row is how the Activity went (CONTEXT.md, Status), never its Approval's words.
    const row = within(dialog).getByText("Status", { selector: "dt" }).parentElement;
    expect(within(row).queryByText("Waiting for HR")).toBeNull();
    expect(within(row).getByRole("button", { name: /^Set the Status/ })).toBeInTheDocument();
  });

  it("pins the Activity's actions to the footer", async () => {
    render(<EntryDetail entry={activity()} onClose={() => {}} entries={[]} viewerId="me" />);
    const footer = await screen.findByTestId("entry-detail-footer");
    expect(within(footer).getByRole("button", { name: /Save as template/ })).toBeInTheDocument();
  });

  it("pins Withdraw to the footer at the standard size", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2099-10-28T02:00:00Z") });
    render(<EntryDetail entry={offset()} onClose={() => {}} entries={[]} viewerId="me" onWithdraw={() => {}} />);
    vi.useRealTimers();
    const footer = await screen.findByTestId("entry-detail-footer");
    const withdraw = within(footer).getByRole("button", { name: "Withdraw" });
    expect(withdraw).not.toHaveClass("h-7");
    expect(screen.getAllByText("Approved")).toHaveLength(1);
  });

  it("pins no footer when the entry has no action", async () => {
    render(<EntryDetail entry={offset({ employee: { id: "other", name: "Ben Lim" } })} onClose={() => {}} entries={[]} viewerId="me" onWithdraw={() => {}} />);
    await screen.findByRole("dialog");
    expect(screen.queryByTestId("entry-detail-footer")).toBeNull();
  });
});
