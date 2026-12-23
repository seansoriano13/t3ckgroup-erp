import { describe, it, expect } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReleaseCard from "./ReleaseCard";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";

const card = {
  id: "rel-1",
  kind: "may",
  year: 2026,
  coverageStart: "2025-10-01",
  coverageEnd: "2026-03-31",
  collectionCutoff: "2026-04-30",
  releasedOn: "2026-05-15",
  referenceNo: "CHK-1001",
  employee: { id: "e-1", name: "Dina Owner" },
  isMine: true,
  total: 821.42,
  state: "waiting",
  canConfirm: true,
  history: [],
  lines: [
    { lineId: "l-1", sorNo: "SOR-001", clientName: "Acme", projectTitle: "Ropes", parts: [{ role: "deal_owner", percent: 80 }], share: 410.71, cuts: [], amount: 410.71 },
    { lineId: "l-2", sorNo: "SOR-002", clientName: "Bravo", projectTitle: "Nets", parts: [{ department: "Operations", position: "Driver", percent: 100 }], share: 608.46, amount: 410.71, cuts: [
      { key: "kpi", percent: 25, amount: 152.11, reason: "A score of 65 for Oct 2025 to Mar 2026. The KPI table pays 75% of the share." },
      { key: "adjustment", percent: 10, amount: 45.64, reason: "Lost the papers" },
    ] },
  ],
};

function show(value = card) {
  const calls = stubCommissionRpc({ card: value });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReleaseCard releaseId="rel-1" />
    </QueryClientProvider>,
  );
  return calls;
}
const sent = (calls, name) => calls.find((c) => c.name === name)?.args;
const dialog = () => within(screen.getByRole("dialog"));

describe("a person's release card", () => {
  it("shows their lines, the total and how it was paid", async () => {
    show();
    expect(await screen.findByText("May 2026")).toBeInTheDocument();
    expect(screen.getByText(/CHK-1001/)).toBeInTheDocument();
    expect(screen.getByText(/^Cycle: .*2025 to .*2026 · Cut-off: .*Apr.*2026/)).toBeInTheDocument();
    expect(screen.getAllByText("₱410.71")).toHaveLength(2);
    expect(screen.getByText("₱821.42")).toBeInTheDocument();
    expect(screen.getByText("Before cuts: ₱608.46")).toBeInTheDocument();
    expect(screen.getByText("KPI Score 25%: less ₱152.11. A score of 65 for Oct 2025 to Mar 2026. The KPI table pays 75% of the share.")).toBeInTheDocument();
    expect(screen.getByText("Adjustment 10%: less ₱45.64. Lost the papers")).toBeInTheDocument();
  });

  it("shows what was taken for a case decided after payment as its own line, also when nothing was left (#1910)", async () => {
    const charge = { caseId: "c-1", sorNo: "SOR-000", paidOn: { kind: "november", year: 2025 }, percent: 40, reason: "Major case, for Oct 3, 2025: Two crates fell.", amount: 900, taken: 821.42, dropped: 78.58 };
    show({ ...card, charges: [charge], total: 0, state: null, canConfirm: false });
    const row = within((await screen.findByText("Negligence Case on SOR-000")).closest("li"));
    expect(row.getByText("40% off what you were paid for it on the November 2025 release. Major case, for Oct 3, 2025: Two crates fell.")).toBeInTheDocument();
    expect(row.getByText("−₱821.42")).toBeInTheDocument();
    expect(row.getByText("There was not enough on this release. The other ₱78.58 is dropped, not carried over.")).toBeInTheDocument();
    expect(screen.getByText("Total").parentElement).toHaveTextContent("Total₱0.00");
    expect(screen.queryByRole("button", { name: "Received" })).not.toBeInTheDocument();
  });

  it("shows their department's total, and a head each of their people", async () => {
    show({ ...card, departments: [{ name: "Operations", amount: 2567.8 }] });
    expect(await screen.findByRole("region", { name: "Your department" })).toHaveTextContent("Operations total₱2,567.80");
    expect(screen.queryByRole("list", { name: "People in Operations" })).not.toBeInTheDocument();
    cleanup();

    // A head it pays nothing: no lines and nothing to confirm.
    show({
      ...card, lines: [], total: 0, state: null, canConfirm: false,
      departments: [{ name: "Operations", amount: 2567.8, isHead: true, people: [{ employee: { id: "e-5", name: "Pat Packer", avatar_path: null }, amount: 321.09 }] }],
    });
    const people = within(await screen.findByRole("list", { name: "People in Operations" }));
    expect(people.getByText("Pat Packer")).toBeInTheDocument();
    expect(people.getByText("₱321.09")).toBeInTheDocument();
    expect(screen.getByText("There is no amount for you on this release.")).toBeInTheDocument();
    expect(screen.queryByText("Total")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Received" })).not.toBeInTheDocument();
  });

  it("confirms Received after asking once more", async () => {
    const calls = show();
    fireEvent.click(await screen.findByRole("button", { name: "Received" }));
    fireEvent.click(dialog().getByRole("button", { name: "Confirm Received" }));
    await waitFor(() => expect(sent(calls, "commission_confirm_receipt")).toEqual({ p_release_id: "rel-1", p_received: true, p_note: null }));
  });

  it("needs a note for Not received", async () => {
    const calls = show();
    fireEvent.click(await screen.findByRole("button", { name: "Not received" }));
    const send = dialog().getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    fireEvent.change(dialog().getByLabelText("What is wrong"), { target: { value: " Nothing arrived " } });
    fireEvent.click(send);
    await waitFor(() => expect(sent(calls, "commission_confirm_receipt")).toEqual({ p_release_id: "rel-1", p_received: false, p_note: "Nothing arrived" }));
  });

  it("offers no answer once confirmed, or on someone else's card", async () => {
    show({ ...card, state: "disputed", canConfirm: false, history: [{ action: "not_received", note: "Nothing arrived", at: "2026-05-16T03:00:00Z", by: { name: "Dina Owner" } }] });
    expect(await screen.findByText(/Nothing arrived/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says so when there is no amount", async () => {
    stubRpc("commission_release_card", () => {
      throw Object.assign(new Error(), { pgrst: { code: "P0002", message: "There is no amount for you on this Commission Release." } });
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReleaseCard releaseId="rel-1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("There is no amount for you on this Commission Release.")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
  });
});
