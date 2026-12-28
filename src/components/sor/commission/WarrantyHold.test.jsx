import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import * as AuthContext from "../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { sorCommissionView } from "@/test/stubs/sorCommissionView";
import { outcomeLines } from "./negligence/negligenceView";
import PersonPage from "./PersonPage";
import ReleaseCard from "./ReleaseCard";
import ReleaseConditions from "./ReleaseConditions";
import ReleaseLine from "./ReleaseLine";
import { paidInAll, warrantyBadge, warrantyNote } from "./warrantyView";
import { personSentence, zoomLevels, zoomModel, zoomStart } from "./zoom/zoomModel";

const wrap = (ui) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const NOT_YET = { cycleStart: "2027-04-01", cycleEnd: "2027-09-30", release: null, onRelease: false, paidOutside: false, waiting: ["warranty"], lateFor: null };
const MAY = { ...NOT_YET, release: { id: "rel-2", kind: "may", year: 2028, status: "draft" }, onRelease: true, waiting: [] };
const hold = (extra) => ({ percent: 10, state: "waiting", schedule: NOT_YET, canRecord: false, canUndo: false, history: [], ...extra });
const finance = (extra) => hold({ held: 5000, canRecord: true, ...extra });
const row = () => screen.findByRole("listitem", { name: "Warranty Hold" });

beforeEach(() => vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "kiko" } }));
afterEach(() => vi.restoreAllMocks());

describe("among the Release Conditions", () => {
  const full = { key: "full_collection", done: true, by: { name: "Nora Lim" }, at: "2027-05-20T02:00:00Z", collectedOn: "2027-05-19", canTick: true, history: [] };
  const show = (warrantyHold, condition = full) => {
    const calls = stubCommissionRpc({ conditions: { opportunityId: "sor-1", eligible: true, ready: true, missing: [], conditions: [condition], ...(warrantyHold && { warrantyHold }) } });
    wrap(<ReleaseConditions opportunityId="sor-1" />);
    return calls;
  };
  const sent = (calls, name) => calls.find((c) => c.name === name)?.args;

  it("is typed with the Full Collection tick, and may be left out", async () => {
    const calls = show(null, { ...full, done: false });
    const tick = await screen.findByRole("button", { name: "Tick Full Collection" });
    fireEvent.change(screen.getByLabelText("Date the client finished paying"), { target: { value: "2027-05-19" } });
    expect(tick).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/^Kept back for the warranty/), { target: { value: "-1" } });
    expect(tick).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Kept back for the warranty/), { target: { value: "5000" } });
    fireEvent.click(tick);
    await waitFor(() => expect(sent(calls, "commission_tick_condition")).toEqual({ p_opportunity_id: "sor-1", p_condition: "full_collection", p_collected_on: "2027-05-19", p_held_back: 5000 }));
  });

  it("reads a typed zero as nothing kept back", async () => {
    const calls = show(null, { ...full, done: false });
    const tick = await screen.findByRole("button", { name: "Tick Full Collection" });
    fireEvent.change(screen.getByLabelText("Date the client finished paying"), { target: { value: "2027-05-19" } });
    fireEvent.change(screen.getByLabelText(/^Kept back for the warranty/), { target: { value: "0" } });
    expect(tick).toBeEnabled();
    fireEvent.click(tick);
    await waitFor(() => expect(sent(calls, "commission_tick_condition")).toMatchObject({ p_condition: "full_collection" }));
    expect(sent(calls, "commission_tick_condition").p_held_back ?? null).toBeNull();
  });

  it("warns when the part kept back is the whole contract value or more", async () => {
    show(finance({ percent: 100, coversContract: true }));
    expect(within(await row()).getByText(/is now the whole contract value or more/)).toBeInTheDocument();
  });

  it("says what an undone tick and an undone return had recorded, in pesos only when they came", async () => {
    const people = { by: { name: "Nora Lim" }, at: "2028-01-16T02:00:00Z", undoneBy: { name: "Nora Lim" }, undoneAt: "2028-01-17T02:00:00Z", reason: "Wrong day" };
    const undone = { ...people, percent: 4, returnedOn: "2028-01-15", note: "Broken crates" };
    const ticked = { ...people, collectedOn: "2027-05-19", heldPercent: 10 };
    show(finance({ history: [{ ...undone, returned: 2000 }, { ...undone, undoneAt: "2028-01-18T02:00:00Z", percent: 0, returnedOn: null }] }), { ...full, history: [{ ...ticked, held: 5000 }] });
    expect((await row()).textContent).toContain("Recorded by Nora Lim on Jan 16, 2028: returned Jan 15, 2028, 4% of the contract (₱2,000.00) (Broken crates), undone by Nora Lim on Jan 17, 2028: Wrong day");
    expect((await row()).textContent).toContain("nothing came back (Broken crates), undone by");
    expect(screen.getByText(/^Ticked by Nora Lim/).textContent).toBe("Ticked by Nora Lim on Jan 16, 2028, paid May 19, 2027, 10% of the contract kept back (₱5,000.00), undone by Nora Lim on Jan 17, 2028: Wrong day");
  });

  it("keeps the undone return on record when nothing is kept back any more, without pesos", async () => {
    stubCommissionRpc({ conditions: { opportunityId: "sor-1", eligible: true, ready: false, missing: [], conditions: [full], warrantyHistory: [
      { by: { name: "Nora Lim" }, at: "2028-01-16T02:00:00Z", undoneBy: { name: "Nora Lim" }, undoneAt: "2028-01-17T02:00:00Z", percent: 4, returnedOn: "2028-01-15" }] } });
    wrap(<ReleaseConditions opportunityId="sor-1" />);
    expect((await row()).textContent).toContain("returned Jan 15, 2028, 4% of the contract, undone by");
    expect((await row()).textContent).not.toContain("₱");
  });

  it("shows a percentage and no pesos to someone without the full view, and nothing to press", async () => {
    show(hold());
    const item = within(await row());
    expect(item.getByText(/10% of the contract/)).toBeInTheDocument();
    expect(item.getByText("Waiting")).toBeInTheDocument();
    expect(item.queryByRole("button")).not.toBeInTheDocument();
    expect((await row()).textContent).not.toContain("₱");
  });

  it("records all of it with a date alone", async () => {
    const calls = show(finance());
    fireEvent.click(within(await row()).getByRole("button", { name: "Record return" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.queryByLabelText(/^Reason/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Date the client returned it/), { target: { value: "2028-01-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent(calls, "commission_record_warranty_return")).toEqual({ p_opportunity_id: "sor-1", p_returned_on: "2028-01-15", p_amount: null, p_reason: null }));
  });

  it.each([
    ["Part of it", { p_returned_on: "2028-01-15", p_amount: 2000 }],
    ["None of it", { p_returned_on: null, p_amount: 0 }],
  ])("asks for a reason with: %s", async (what, args) => {
    const calls = show(finance());
    fireEvent.click(within(await row()).getByRole("button", { name: "Record return" }));
    fireEvent.click(screen.getByRole("button", { name: what }));
    if (args.p_amount) {
      fireEvent.change(screen.getByLabelText(/^Date the client returned it/), { target: { value: "2028-01-15" } });
      fireEvent.change(screen.getByLabelText(/^Amount that came back/), { target: { value: "5000" } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Broken crates" } });
      // All of it is not a part of it.
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      fireEvent.change(screen.getByLabelText(/^Amount that came back/), { target: { value: "2000" } });
    } else {
      expect(screen.queryByLabelText(/^Date the client returned it/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Broken crates" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent(calls, "commission_record_warranty_return")).toEqual({ p_opportunity_id: "sor-1", p_reason: "Broken crates", ...args }));
  });

  it("says what came back and its release, and can be undone with a reason", async () => {
    const calls = show(finance({
      canRecord: false, canUndo: true, state: "returned", percent: 10, returnedPercent: 4, returned: 2000, returnedOn: "2028-01-15", by: { name: "Nora Lim" }, at: "2028-01-16T02:00:00Z", reason: "Broken crates", schedule: MAY,
    }));
    const item = within(await row());
    expect(item.getByText("Partly returned")).toBeInTheDocument();
    expect(item.getByText(/returned Jan 15, 2028 · 4% of the contract, ₱2,000.00/)).toBeInTheDocument();
    expect(item.getByText("Broken crates")).toBeInTheDocument();
    expect(item.getByText("May 2028")).toBeInTheDocument();
    fireEvent.click(item.getByRole("button", { name: "Undo what was returned" }));
    fireEvent.change(item.getByLabelText("Reason for undoing what was returned"), { target: { value: "Wrong day" } });
    fireEvent.click(item.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent(calls, "commission_undo_condition")).toEqual({ p_opportunity_id: "sor-1", p_condition: "warranty_return", p_reason: "Wrong day" }));
  });
});

describe("in the picture", () => {
  // Kiko's 1,496.25: 149.63 of it waits.
  const open = (warranty, warrantyHold, options = {}) => {
    const view = sorCommissionView("kiko", options);
    view.conditions.warrantyHold = hold(warrantyHold);
    const share = view.split.departmentShares.flatMap((d) => d.positions ?? []).flatMap((p) => p.holders).find((h) => h.employee.id === "kiko");
    Object.assign(share, { paid: 1346.62, warranty: { waits: 149.63, comesBack: 149.63, paid: 149.63, cuts: [], ...warranty } });
    const model = zoomModel(view, "kiko");
    const { id } = zoomStart(model);
    return { words: personSentence(model, id).join(" "), last: zoomLevels(model, id)[3].pieces.map((p) => [p.names[0], p.figures[0]]) };
  };

  it("shows what is paid now and what waits", () => {
    const { words, last } = open({}, {}, { settled: true });
    expect(last).toEqual([["Paid", "₱1,346.62"], ["Waits for the warranty", "₱149.63"]]);
    expect(words).toBe("You are paid ₱1,346.62. Packer. Nothing was cut. Another ₱149.63 waits until the client returns the part kept back for the warranty.");
  });

  it("says where the part went once the client answered, with its own cuts", () => {
    const cuts = [{ key: "kpi", percent: 20, amount: 29.93, reason: "A score of 65" }];
    expect(open({ paid: 119.7, cuts }, { state: "returned", schedule: MAY }).words).toContain("Another ₱119.70 would come on the May 2028 release, from the part kept back for the warranty. KPI Score 20%: less ₱29.93. A score of 65.");
    expect(open({}, { state: "returned", schedule: { ...MAY, release: { ...MAY.release, status: "released" } } }).words).toContain("Another ₱149.63 was paid on the May 2028 release");
    expect(open({ comesBack: 0, paid: 0 }, { state: "not_returned" }).words).toContain("The client never returned the part kept back for the warranty, so your other ₱149.63 is not paid.");
  });
});

describe("on My commission", () => {
  it("shows the waiting part apart, and adds both up", async () => {
    const base = { sorCode: "SOR-001", projectTitle: "Ropes", clientName: "Acme", contractDate: "2027-05-04", parts: [{ role: "deal_owner", percent: 80 }], departments: [] };
    const w = { percent: 10, state: "waiting", waits: 100, comesBack: 100, paid: 100 };
    stubCommissionRpc({ person: {
      employee: { id: "kiko", name: "Kiko" }, isMine: true, fullView: false, projected: [], unrated: [], releases: [], charges: [],
      realized: [
        { ...base, id: "a", amount: 1000, paid: 900, warranty: w },
        { ...base, id: "b", sorCode: "SOR-002", amount: 1000, paid: 900, warranty: { ...w, state: "not_returned", comesBack: 0, paid: 0 } },
        { ...base, id: "c", sorCode: "SOR-003", amount: 1000, paid: 900, warranty: { ...w, state: "returned", paid: 75, cut: { paid: 75, cuts: [{ key: "kpi", percent: 25, amount: 25, reason: "Low" }] } } },
      ],
    } });
    wrap(<PersonPage />);
    expect(await screen.findByText("₱100.00 waits for the warranty")).toBeInTheDocument();
    expect(screen.getAllByText("₱900.00 now")).toHaveLength(3);
    expect(screen.getByText("₱100.00 is not paid: the client never returned it")).toBeInTheDocument();
    expect(screen.getByText("₱75.00 from the part kept back")).toHaveAttribute("title", "KPI Score 25%: less ₱25.00");
    expect(screen.getByText(/An estimate/)).toHaveTextContent("₱2,900.00 in all, ₱2,875.00 after cuts, of which ₱100.00 waits for the warranty");
  });

  it("names each part on the release card", async () => {
    const line = { sorNo: "SOR-001", clientName: "Acme", projectTitle: "Ropes", parts: [{ role: "deal_owner", percent: 80 }], cuts: [], heldPercent: 10, split: { full: 1000, now: 900, waits: 100 } };
    stubCommissionRpc({ card: {
      id: "rel-1", kind: "may", year: 2028, releasedOn: "2028-05-15", referenceNo: "X", employee: { id: "kiko" }, isMine: true, total: 1000, state: "received", history: [], charges: [],
      lines: [{ ...line, lineId: "1", part: "main", share: 900, amount: 900 }, { ...line, lineId: "2", part: "warranty", share: 100, amount: 100 }],
    } });
    wrap(<ReleaseCard releaseId="rel-1" />);
    expect(await screen.findByText("₱100.00 of ₱1,000.00 is kept back for the warranty (10% of the contract)")).toBeInTheDocument();
    expect(screen.getByText("The part kept back for the warranty (10% of the contract)")).toBeInTheDocument();
  });
});

describe("on a release line", () => {
  it("warns on a Draft when the part kept back is the whole contract value or more", () => {
    stubCommissionRpc();
    const line = { id: "l", status: "in_release", part: "main", sorNo: "SOR-001", contractValue: 4000, commissionPool: 0, hold: { held: 5000, contract: 5000, percent: 100 }, approved: null, history: [], people: [] };
    const { unmount } = wrap(<ReleaseLine isDraft canManage={false} line={line} />);
    expect(screen.getByText(/is now the whole contract value or more/)).toBeInTheDocument();
    unmount();
    wrap(<ReleaseLine isDraft canManage={false} line={{ ...line, hold: { held: 5000, contract: 50000, percent: 10 } }} />);
    expect(screen.queryByText(/is now the whole contract value or more/)).not.toBeInTheDocument();
  });

  it("shows what is paid now and what waits, for each person", () => {
    stubCommissionRpc();
    wrap(<ReleaseLine isDraft={false} canManage={false} line={{
      id: "l", status: "in_release", part: "main", sorNo: "SOR-001", contractValue: 50000, commissionableRevenue: 40000, commissionPool: 900, releaseAmount: 900, keptByCompany: 0, unassignedAmount: 0, collectedOn: "2027-05-19",
      hold: { held: 5000, returned: null, returnedOn: null, contract: 50000, percent: 10 }, approved: { at: "2027-10-01" }, history: [],
      people: [{ employee: { id: "k", name: "Kiko" }, parts: [{ role: "deal_owner", percent: 100, amount: 900 }], amount: 900, releaseAmount: 900, cuts: [], adjustment: null, split: { full: 1000, now: 900, waits: 100 } }],
    }} />);
    expect(screen.getByText("Kept back for the warranty").parentElement).toHaveTextContent("₱5,000.00 (10%)");
    expect(within(screen.getByRole("listitem", { name: "Kiko" })).getByText(/Waits for the warranty/).parentElement).toHaveTextContent("₱100.00 of ₱1,000.00");
  });
});

describe("the words", () => {
  it("say what came of it", () => {
    expect(warrantyBadge({ state: "returned", percent: 10, returnedPercent: 10 }).label).toBe("Returned");
    expect(warrantyNote({ state: "returned", waits: 10, comesBack: 5 })).toBe("₱5.00 from the part kept back");
    expect(paidInAll({ paid: 9 })).toBe(9);
  });

  it("tell what a Negligence Case does to that part", () => {
    const outcome = { state: "after_payment", percent: 40, release: { kind: "may", year: 2027, status: "released" }, people: [], warranty: { state: "not_on_release", percent: 40 } };
    const { text, warranty } = outcomeLines({ outcome, decision: { level: "major" }, department: "Operations", people: [{ employee: { id: "k", name: "Kiko" } }] }, "x");
    expect(text).toMatch(/^This SOR was already paid/);
    expect(warranty.text).toBe("It takes 40% off that part too, once it is on a release.");
  });
});
