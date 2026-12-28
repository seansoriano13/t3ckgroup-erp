import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import ReleaseList from "./ReleaseList";
import * as AuthContext from "../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";

const header = { id: "rel-1", kind: "may", year: 2026, status: "released", coverageStart: "2025-10-01", coverageEnd: "2026-03-31", releasedOn: "2026-05-15" };
const confirmations = {
  ...header,
  canAnswer: false,
  people: [
    { employee: { id: "e-1", name: "Dina Owner" }, state: "disputed", overdue: true, history: [{ action: "not_received", at: "2026-05-16T03:00:00Z", by: { name: "Dina Owner" } }] },
    { employee: { id: "e-2", name: "Sam Head" }, state: "received", overdue: false, history: [] },
  ],
};
const released = { ...header, lineCount: 0, canManage: false, canRelease: true, referenceNo: "CHK-1001", proofUrl: "https://example.test/p.pdf", releasedBy: { name: "Fin" }, approvedBy: { name: "Mara" }, approvedAt: "2026-05-01T03:00:00Z", lines: [], charges: [], totals: { released: 0, keptByCompany: 0, notAssigned: 0 }, finalApproval: { people: [] } };

function show(stubs, path = "/sors/commission?tab=releases&release=rel-1") {
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "u-1", name: "Rae" } });
  const calls = stubCommissionRpc(stubs);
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
const dialog = () => within(screen.getByRole("dialog", { name: /Mark|Answer/ }));
const hr = { releases: { canSee: false, canManage: false, releases: [] }, followUp: [header], confirmations };

describe("following up a Released release", () => {
  it("gives HR names and states, flags the late, and no amounts or answer", async () => {
    show(hr);
    const dina = await screen.findByRole("listitem", { name: "Dina Owner" });
    expect(within(dina).getByText("In dispute")).toBeInTheDocument();
    expect(within(dina).getByText("Over 7 days")).toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "Sam Head" })).getByText("Received")).toBeInTheDocument();
    expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Answer/ })).not.toBeInTheDocument();
  });

  it("lets Finance answer a dispute with a note", async () => {
    const calls = show({ releases: { canSee: true, canManage: false, releases: [header] }, release: released, confirmations: { ...confirmations, canAnswer: true } });
    fireEvent.click(await screen.findByRole("button", { name: "Answer Dina Owner" }));
    fireEvent.change(dialog().getByLabelText("Your answer"), { target: { value: "Sent again today" } });
    fireEvent.click(dialog().getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(sent(calls, "commission_answer_dispute")).toEqual({ p_release_id: "rel-1", p_employee_id: "e-1", p_note: "Sent again today" }));
    expect(screen.getByRole("link", { name: "Proof file" })).toHaveAttribute("href", "https://example.test/p.pdf");
  });

  it("lets Finance mark an Approved release Released with a reference number and a date", async () => {
    const approved = { ...released, status: "approved", releasedOn: null, referenceNo: null, proofUrl: null };
    const calls = show({ releases: { canSee: true, canManage: false, releases: [approved] }, release: approved });
    fireEvent.click(await screen.findByRole("button", { name: "Mark released" }));
    const confirm = () => dialog().getByRole("button", { name: "Mark released" });
    expect(confirm()).toBeDisabled();
    fireEvent.change(dialog().getByLabelText("Reference number"), { target: { value: " CHK-1001 " } });
    expect(confirm()).toBeDisabled();
    fireEvent.change(dialog().getByLabelText("Date released"), { target: { value: "2026-05-15" } });
    fireEvent.click(confirm());
    await waitFor(() => expect(sent(calls, "commission_mark_released")).toEqual({ p_release_id: "rel-1", p_reference: "CHK-1001", p_released_on: "2026-05-15", p_proof_url: null }));
  });
});
