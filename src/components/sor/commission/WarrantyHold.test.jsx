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
const hold = (extra) => ({ percent: 10, state: "waiting", schedule: NOT_YET, payments: [], canRecord: false, history: [], ...extra });
const finance = (extra) => hold({ held: 5000, waits: 5000, waitsPercent: 10, canRecord: true, ...extra });
const payment = (id, extra) => ({ id, returnedOn: "2028-01-15", percent: 4, amount: 2000, by: { name: "Nora Lim" }, at: "2028-01-16T02:00:00Z", schedule: MAY, canUndo: true, ...extra });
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
    const undone = { ...people, id: "u1", percent: 4, returnedOn: "2028-01-15", note: "Broken crates" };
    const ticked = { ...people, collectedOn: "2027-05-19", heldPercent: 10 };
    show(finance({ history: [{ ...undone, returned: 2000 }, { ...undone, id: "u2", closed: true, percent: 6, rest: 3000, returnedOn: null }] }), { ...full, history: [{ ...ticked, held: 5000 }] });
    expect((await row()).textContent).toContain("Recorded by Nora Lim on Jan 16, 2028: returned Jan 15, 2028, 4% of the contract (₱2,000.00) (Broken crates), undone by Nora Lim on Jan 17, 2028: Wrong day");
    expect((await row()).textContent).toContain("the rest will not come back, 6% of the contract (₱3,000.00) (Broken crates), undone by");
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

  it("records a payment with its date, and all that still waits unless less is typed", async () => {
    const calls = show(finance({ state: "partly_returned", returnedPercent: 4, returned: 2000, waitsPercent: 6, waits: 3000, payments: [payment("p1")] }));
    expect((await row()).textContent).toContain("Came back: ₱2,000.00 (4% of the contract). Still waits: ₱3,000.00 (6% of the contract).");
    fireEvent.click(within(await row()).getByRole("button", { name: "Record payment" }));
    const save = screen.getByRole("button", { name: "Save payment" });
    expect(save).toBeDisabled();
    expect(screen.getByLabelText(/^Date returned/)).toHaveFocus();
    fireEvent.change(screen.getByLabelText(/^Date returned/), { target: { value: "2028-02-15" } });
    expect(screen.getByLabelText(/^Amount returned/)).toHaveValue(3000);
    // No reason is asked for a part of it.
    expect(screen.queryByLabelText(/^Reason/)).not.toBeInTheDocument();
    for (const [amount, says] of [["3000.01", "Only ₱3,000.00 still waits, so a payment cannot be more than that."], ["0", "The amount must be more than zero."], ["-5", "The amount must be more than zero."], ["", ""]]) {
      fireEvent.change(screen.getByLabelText(/^Amount returned/), { target: { value: amount } });
      expect(save).toBeDisabled();
      expect(screen.getByLabelText(/^Amount returned/)).toHaveAccessibleDescription(says);
      if (says) expect(screen.getByText(says)).toBeVisible();
    }
    fireEvent.change(screen.getByLabelText(/^Amount returned/), { target: { value: "1000" } });
    expect(screen.getByLabelText(/^Amount returned/)).toBeValid();
    fireEvent.click(save);
    await waitFor(() => expect(sent(calls, "commission_record_warranty_return")).toEqual({ p_opportunity_id: "sor-1", p_returned_on: "2028-02-15", p_amount: 1000 }));
  });

  it("says that the rest will not come only with a reason", async () => {
    const calls = show(finance());
    fireEvent.click(within(await row()).getByRole("button", { name: "The rest will not come back" }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(screen.getByLabelText(/^Reason/)).toHaveFocus();
    expect(screen.getByText("Everyone who can open this SOR can read the reason.")).toBeVisible();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: " Broken crates " } });
    fireEvent.click(save);
    await waitFor(() => expect(sent(calls, "commission_record_warranty_return")).toEqual({ p_opportunity_id: "sor-1", p_returned_on: null, p_amount: 0, p_reason: "Broken crates" }));
  });

  it("lists each payment with its release, and offers Undo only on the ones the database lets go", async () => {
    const calls = show(finance({
      canRecord: false, state: "returned", returnedPercent: 6, returned: 3000, waits: undefined, waitsPercent: undefined,
      payments: [
        payment("p1", { canUndo: false, schedule: { ...MAY, release: { id: "rel-1", kind: "november", year: 2027, status: "released" } } }),
        payment("p2", { returnedOn: "2028-02-15", percent: 2, amount: 1000 }),
      ],
      closed: { by: { name: "Nora Lim" }, at: "2028-03-01T02:00:00Z", percent: 4, amount: 2000, reason: "Broken crates", canUndo: true },
    }));
    const item = within(await row());
    expect(item.getByText("The rest will not come back")).toBeInTheDocument();
    expect(item.queryByRole("button", { name: /^(Record|The rest)/ })).not.toBeInTheDocument();
    const [first, second, rest] = within(item.getByRole("list", { name: "What the client returned" })).getAllByRole("listitem");
    expect(first).toHaveTextContent("Returned Jan 15, 2028: ₱2,000.00 (4% of the contract)");
    expect(first).toHaveTextContent("Release: November 2027");
    expect(within(first).queryByRole("button")).not.toBeInTheDocument();
    expect(second).toHaveTextContent("Release: May 2028");
    expect(rest).toHaveTextContent("Will not come back: ₱2,000.00 (4% of the contract)Broken crates");
    fireEvent.click(within(second).getByRole("button", { name: "Undo the payment of Feb 15, 2028, ₱1,000.00" }));
    expect(within(second).getByText("This also undoes that the rest will not come back, with the same reason.")).toBeVisible();
    fireEvent.change(within(second).getByLabelText(/^Reason/), { target: { value: "Wrong day" } });
    fireEvent.click(within(second).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent(calls, "commission_undo_condition")).toEqual({ p_opportunity_id: "sor-1", p_condition: "warranty_return", p_reason: "Wrong day", p_payment_id: "p2" }));
  });

  it("undoes that the rest will not come, with a reason", async () => {
    const calls = show(finance({ canRecord: false, state: "not_returned", returnedPercent: 0, returned: 0, closed: { by: { name: "Nora Lim" }, at: "2028-03-01T02:00:00Z", percent: 10, amount: 5000, reason: "Broken crates", canUndo: true } }));
    const item = within(await row());
    expect(item.getByText("Not returned")).toBeInTheDocument();
    fireEvent.click(item.getByRole("button", { name: "Undo closing the rest" }));
    fireEvent.change(item.getByLabelText(/^Reason/), { target: { value: "They paid" } });
    fireEvent.click(item.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent(calls, "commission_undo_condition")).toEqual({ p_opportunity_id: "sor-1", p_condition: "warranty_closed", p_reason: "They paid" }));
  });
});

describe("the focus", () => {
  it("goes to the first field of a form, and back to its button when the form closes", async () => {
    stubCommissionRpc({ conditions: { opportunityId: "sor-1", eligible: true, ready: true, missing: [], conditions: [{ key: "finance_validation", done: true, by: { name: "Nora Lim" }, at: "2027-05-20T02:00:00Z", canUndo: true, history: [] }, { key: "full_collection", done: true, by: { name: "Nora Lim" }, at: "2027-05-20T02:00:00Z", history: [] }], warrantyHold: finance({ state: "partly_returned", returnedPercent: 4, returned: 2000, waitsPercent: 6, waits: 3000, payments: [payment("p1"), payment("p2", { returnedOn: "2028-01-15", amount: undefined, percent: 1 })] }) } });
    wrap(<ReleaseConditions opportunityId="sor-1" />);
    for (const [name, field] of [["Record payment", /^Date returned/], ["The rest will not come back", /^Reason/], ["Undo the payment of Jan 15, 2028, ₱2,000.00", /^Reason/], ["Undo the payment of Jan 15, 2028, 1% of the contract", /^Reason/], ["Undo Finance Validation", /^Reason/]]) {
      fireEvent.click(await screen.findByRole("button", { name }));
      expect(screen.getByLabelText(field), name).toHaveFocus();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("button", { name }), name).toHaveFocus();
    }
    // Opening another form closes this one, and the focus stays in the new one.
    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo the payment of Jan 15, 2028, ₱2,000.00" }));
    expect(screen.queryByLabelText(/^Date returned/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Reason/)).toHaveFocus();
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
    const line = (kind, status, extra) => ({ release: { kind, year: 2028, status }, settled: status !== "draft", paidOutside: false, ...extra });
    const lines = [line("may", "released", { amount: 50, paid: 40 }), line("november", "draft", { amount: 30, paid: 30 })];
    expect(open({ paid: 139.63, lines, pending: 9.63, cuts: [{ ...cuts[0], amount: 10 }] }, { state: "partly_returned", schedule: MAY }).words).toContain(
      "From the part kept back for the warranty, ₱40.00 was paid on the May 2028 release, ₱30.00 would come on the November 2028 release, ₱9.63 joins a later release and ₱60.00 waits until the client returns it. KPI Score 20%: less ₱10.00. A score of 65.");
    expect(open({ comesBack: 50, paid: 50, lines: lines.slice(0, 1) }, { state: "returned", schedule: MAY }).words).toContain("The client will not return the rest, so ₱99.63 is not paid.");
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
      lines: [{ ...line, lineId: "1", part: "main", share: 900, amount: 900 }, { ...line, lineId: "2", part: "warranty", share: 50, amount: 50, split: { ...line.split, before: 20, left: 30 } }],
    } });
    wrap(<ReleaseCard releaseId="rel-1" />);
    expect(await screen.findByText("₱100.00 of ₱1,000.00 is kept back for the warranty (10% of the contract)")).toBeInTheDocument();
    expect(screen.getByText("The part kept back for the warranty (10% of the contract). ₱20.00 was paid before, ₱30.00 is left after this")).toBeInTheDocument();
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

describe("a line with several payments", () => {
  it("writes them out, with each that joined or left, and says what other releases pay of the same part", () => {
    stubCommissionRpc();
    wrap(<ReleaseLine isDraft={false} canManage={false} line={{
      id: "l", status: "in_release", part: "warranty", sorNo: "SOR-001", contractValue: 50000, commissionableRevenue: 40000, commissionPool: 50, releaseAmount: 50, keptByCompany: 0, unassignedAmount: 0, collectedOn: "2027-05-19",
      hold: { held: 5000, before: 1000, returned: 2500, returnedOn: "2028-02-15", contract: 50000, percent: 10, payments: [{ returnedOn: "2028-01-15", amount: 1500 }, { returnedOn: "2028-02-15", amount: 1000 }] }, approved: { at: "2028-05-01" },
      history: [
        { action: "payment_joined", at: "2028-02-16T02:00:00Z", by: { name: "Nora Lim" }, detail: { returnedOn: "2028-02-15", amount: 1000 } },
        { action: "payment_left", at: "2028-02-17T02:00:00Z", by: { name: "Nora Lim" }, detail: { returnedOn: "2028-02-14", amount: 900 }, reason: "Wrong day" },
      ],
      people: [{ employee: { id: "k", name: "Kiko" }, parts: [{ role: "deal_owner", percent: 100, amount: 50 }], amount: 50, releaseAmount: 50, cuts: [], adjustment: null, split: { full: 1000, now: 900, waits: 100, before: 20, left: 30 } }],
    }} />);
    expect(screen.getByText("Part returned").parentElement).toHaveTextContent("₱2,500.00 in 2 payments: ₱1,500.00 on Jan 15, 2028 · ₱1,000.00 on Feb 15, 2028");
    expect(screen.getByText(/Another payment joined/)).toHaveTextContent("Feb 16, 2028 · Nora Lim · Another payment joined: ₱1,000.00 on Feb 15, 2028");
    expect(screen.getByText(/A payment left/)).toHaveTextContent("A payment left: ₱900.00 on Feb 14, 2028: Wrong day");
    expect(screen.getByText("₱20.00 was paid before, ₱30.00 is left after this")).toBeInTheDocument();
  });
});

describe("the words", () => {
  it("say what came of it", () => {
    expect(warrantyBadge({ state: "returned" }).label).toBe("Returned");
    expect(warrantyBadge({ state: "partly_returned" }).label).toBe("Partly returned");
    const lines = [{ settled: true, amount: 4, paid: 3 }, { settled: false, amount: 2, paid: 2 }];
    expect(warrantyNote({ state: "partly_returned", waits: 10, comesBack: 10, paid: 9, lines, pending: 1 })).toBe("From the part kept back: ₱3.00 paid, ₱3.00 next, ₱3.00 still waits");
    expect(warrantyNote({ state: "returned", waits: 10, comesBack: 5 })).toBe("₱5.00 from the part kept back");
    expect(paidInAll({ paid: 9 })).toBe(9);
  });

  it("tell what a Negligence Case does to that part", () => {
    const outcome = { state: "after_payment", percent: 40, release: { kind: "may", year: 2027, status: "released" }, people: [], warranty: [{ state: "paid_outside" }, { state: "not_on_release", percent: 40 }] };
    const { text, warranty } = outcomeLines({ outcome, decision: { level: "major" }, department: "Operations", people: [{ employee: { id: "k", name: "Kiko" } }] }, "x");
    expect(text).toMatch(/^This SOR was already paid/);
    expect(warranty.map((w) => w.text)).toEqual(["No amount: it was paid outside the app.", "It takes 40% off the rest of that part too, once it is on a release."]);
  });
});
