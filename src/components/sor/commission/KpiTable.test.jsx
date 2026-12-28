import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { kpiScoreService } from "../../../services/kpiScoreService";
import KpiScore from "./KpiScore";
import KpiTableSection from "./KpiTableSection";
import ScoresTab from "./ScoresTab";
import { bandsFromRows } from "./bandRows";
import { KPI_TABLE, countsNote, payLine } from "./kpiView";

// Every percentage here is made up.
const BANDS = [{ from: 70, to: 100, keep: 90 }, { from: 30, to: 69, keep: 45 }, { from: 0, to: 29, keep: null }];
const CYCLE = "2027-04-01";
const cycles = [{ start: "2027-10-01", end: "2028-03-31" }, { start: CYCLE, end: "2027-09-30" }];
const [ana, ben, dina] = [{ id: "a-1", name: "Ana First" }, { id: "b-1", name: "Ben Second" }, { id: "e-1", name: "Dina Owner" }];
const pay = (from, to, keep, used = false) => ({ release: { kind: "november", year: 2027 }, used, from, to, keep });
const standing = { source: "computed", fixed: true, open: null, isOver: true, questionsUntil: "2027-10-07", decider: ana, canDecide: false, canQuestion: false, question: null, answer: null, history: [] };
const score = (overrides) => ({
  employee: dina, isMine: false, cycles, cycleStart: CYCLE, cycleEnd: "2027-09-30", cutsFrom: CYCLE, score: 20, reason: null, gradesHalf: 20, onTimeHalf: null,
  grades: { count: 5, needed: 5, ungraded: 0 }, groupTasks: { onTime: 0, dated: 0, needed: 3, used: false, notYet: 0, onHold: 0, noRecord: 0 }, tasks: [], standing,
  pay: pay(0, 29, null), review: { state: "to_decide", alone: false, canPropose: true, canAgree: false }, ...overrides,
});
const proposed = { percent: 40, reason: "Two teams at once", proposedBy: ana, proposedAt: "2027-10-10T03:00:00Z", agreedBy: null, agreedAt: null };

const show = (ui) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const argsOf = (calls, name) => calls.find((c) => c.name === name)?.args;
const box = async () => within(await screen.findByRole("region", { name: "What this score pays" }));
const section = (bands, canEdit = true) => {
  vi.spyOn(kpiScoreService, "getBands").mockResolvedValue(bands);
  vi.spyOn(kpiScoreService, "getCutStart").mockResolvedValue("2027-04-01");
  const calls = stubCommissionRpc();
  show(<KpiTableSection canEdit={canEdit} />);
  return calls;
};

beforeEach(() => vi.restoreAllMocks());

describe("the KPI table on the Formula tab", () => {
  it("shows each row, the lowest one without a percentage, and the day cuts start; only a Super Admin changes them", async () => {
    section(BANDS, false);
    expect(await screen.findByText("70 to 100")).toBeInTheDocument();
    expect(screen.getByText("45%")).toBeInTheDocument();
    expect(screen.getByText("0 to 29")).toBeInTheDocument();
    expect(screen.getByText("Per person")).toBeInTheDocument();
    expect(await screen.findByText("Cuts start on Apr 1, 2027")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is empty until it is typed: a row ends where the one above it starts, so it has no gap", async () => {
    const calls = section([]);
    expect(await screen.findByText(/The KPI table is not typed yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit the KPI table" }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    type("Row 1, first score", "70");
    type("Row 1, percent paid", "90");
    expect(save).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    expect(save).toBeDisabled();
    type("Row 2, first score", "70");
    type("Row 2, percent paid", "45");
    expect(screen.getByText("Each row starts below the one above it: 70 is not below 70.")).toBeInTheDocument();
    type("Row 2, first score", "30");
    expect(screen.getByText("to 69")).toBeInTheDocument();
    expect(screen.getByText(/^From 0 to 29: both Commission Final Approvers agree/)).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(argsOf(calls, "commission_set_kpi_bands")).toEqual({ p_bands: BANDS }));
  });

  it("closes the gap when a row is removed", async () => {
    const calls = section(BANDS);
    fireEvent.click(await screen.findByRole("button", { name: "Edit the KPI table" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove row 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(argsOf(calls, "commission_set_kpi_bands")).toEqual({ p_bands: [BANDS[0], { from: 0, to: 69, keep: null }] }));
  });

  it("moves the day cuts start", async () => {
    const calls = section(BANDS);
    fireEvent.click(await screen.findByRole("button", { name: "Change day" }));
    const dialog = within(screen.getByRole("dialog", { name: "Change the day cuts start" }));
    expect(dialog.getByRole("button", { name: "Change day" })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Day cuts start"), { target: { value: "2027-10-01" } });
    fireEvent.click(dialog.getByRole("button", { name: "Change day" }));
    await waitFor(() => expect(argsOf(calls, "commission_set_cut_start")).toEqual({ p_day: "2027-10-01" }));
  });

  const LAST = { from: "0", value: "" };
  it.each([
    [[{ from: "0", value: "10" }, LAST], /from 1 to 100/],
    [[{ from: "70.5", value: "10" }, LAST], /from 1 to 100/],
    [[{ from: "101", value: "10" }, LAST], /from 1 to 100/],
    [[{ from: "70", value: "" }, LAST], /0 to 100 percent/],
    [[{ from: "70", value: "101" }, LAST], /0 to 100 percent/],
  ])("does not take %j", (rows, says) => expect(bandsFromRows(rows, KPI_TABLE).problem).toMatch(says));
});

describe("what a score pays", () => {
  it("says from when scores count, and on which release", () => {
    expect(countsNote({ cycleStart: "2026-10-01", cutsFrom: "2027-04-01" })).toBe("Shown only. Scores count for commission in cycles that start on or after Apr 1, 2027.");
    expect(countsNote({ cycleStart: "2027-04-01", cutsFrom: "2027-04-01" })).toBe("Counts for the November 2027 release.");
    expect(countsNote({ cycleStart: "2027-10-01", cutsFrom: "2027-04-01" })).toBe("Counts for the May 2028 release.");
  });

  it("says it by the row of the table, before and after the release", () => {
    expect(payLine({ score: 50, pay: pay(30, 69, 45) })).toBe("A score from 30 to 69 pays 45% of each share on the November 2027 release.");
    expect(payLine({ score: 50, pay: pay(30, 69, 45, true) })).toBe("The November 2027 release paid 45% of each share for this score.");
    expect(payLine({ score: 20, pay: pay(0, 29, null) })).toBe("A score from 0 to 29 is in the lowest row. Both Commission Final Approvers agree on what it pays.");
    expect(payLine({ score: 50, pay: pay(null, null, null) })).toMatch(/not typed yet/);
    expect(payLine({ score: null, pay: pay(30, 69, 45) })).toBeNull();
    expect(payLine({ score: 50 })).toBeNull();
  });

  it("lets a Final Approver propose a percentage with a reason", async () => {
    const calls = stubCommissionRpc({ kpiScore: score() });
    show(<KpiScore employeeId="e-1" />);
    const region = await box();
    const send = region.getByRole("button", { name: "Propose" });
    type("Percent paid", "101");
    type("Reason", " Two teams at once ");
    expect(send).toBeDisabled();
    type("Percent paid", "40");
    fireEvent.click(send);
    await waitFor(() => expect(argsOf(calls, "commission_propose_kpi_keep")).toEqual({ p_employee_id: "e-1", p_cycle: CYCLE, p_percent: 40, p_reason: "Two teams at once" }));
  });

  it("lets the other one agree to it, or propose another", async () => {
    const calls = stubCommissionRpc({ kpiScore: score({ review: { state: "to_agree", alone: false, canPropose: true, canAgree: true, ...proposed } }) });
    show(<KpiScore employeeId="e-1" />);
    const region = await box();
    expect(region.getByText("Ana First proposed 40% on Oct 10, 2027. The other Final Approver has to agree.")).toBeInTheDocument();
    expect(region.getByText("Two teams at once")).toBeInTheDocument();
    expect(region.queryByRole("form")).not.toBeInTheDocument();
    fireEvent.click(region.getByRole("button", { name: "Propose another" }));
    fireEvent.click(region.getByRole("button", { name: "Cancel" }));
    fireEvent.click(region.getByRole("button", { name: "Agree to 40%" }));
    await waitFor(() => expect(argsOf(calls, "commission_agree_kpi_keep")).toEqual({ p_employee_id: "e-1", p_cycle: CYCLE, p_percent: 40 }));
  });

  it("is decided alone for the other Final Approver's own score", async () => {
    stubCommissionRpc({ kpiScore: score({ employee: ben, review: { state: "to_decide", alone: true, canPropose: true, canAgree: false } }) });
    show(<KpiScore employeeId="b-1" />);
    const region = await box();
    expect(region.getByText(/The other Commission Final Approver decides what it pays/)).toBeInTheDocument();
    expect(region.getByText("Nobody decides on their own pay, so you decide this one alone.")).toBeInTheDocument();
    expect(region.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("shows the person the result, the reason and every step, with nothing to press", async () => {
    const history = [
      { action: "keep_proposed", old: 20, new: 20, percent: 40, note: "Two teams at once", at: "2027-10-10T03:00:00Z", by: ana },
      { action: "keep_agreed", old: 20, new: 20, percent: 40, note: null, at: "2027-10-11T03:00:00Z", by: ben },
    ];
    stubCommissionRpc({ kpiScore: score({
      isMine: true, pay: pay(0, 29, 40), standing: { ...standing, history },
      review: { state: null, alone: false, canPropose: false, canAgree: false, ...proposed, agreedBy: ben, agreedAt: "2027-10-11T03:00:00Z" },
    }) });
    show(<KpiScore />);
    const region = await box();
    expect(region.getByText("A score from 0 to 29 is in the lowest row. This one pays 40% of each share on the November 2027 release.")).toBeInTheDocument();
    expect(region.getByText("Ana First and Ben Second agreed on 40% on Oct 11, 2027.")).toBeInTheDocument();
    expect(region.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("Oct 10, 2027 · Ana First · proposed to pay 40% of the share: Two teams at once")).toBeInTheDocument();
    expect(screen.getByText("Oct 11, 2027 · Ben Second · agreed to pay 40% of the share")).toBeInTheDocument();
  });

  it("gives a head the row only, and nobody anything in a cycle without cuts", async () => {
    stubCommissionRpc({ kpiScore: score({ review: undefined }) });
    const { unmount } = show(<KpiScore employeeId="e-1" />);
    expect(await screen.findByText(/^A score from 0 to 29 is in the lowest row/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "What this score pays" })).not.toBeInTheDocument();
    unmount();
    stubCommissionRpc({ kpiScore: score({ cutsFrom: "2027-10-01", pay: undefined, review: undefined }) });
    show(<KpiScore employeeId="e-1" />);
    expect(await screen.findByText(/^Shown only\./)).toBeInTheDocument();
    expect(screen.queryByText(/lowest row/)).not.toBeInTheDocument();
  });

  it("puts who waits for a decision on top of the Scores list, after what is the viewer's own to type", async () => {
    const person = (id, name, over) => ({ employee: { id, name, avatarPath: null }, department: "Sales", score: 80, reason: null, gradesHalf: 80, grades: { count: 5, needed: 5, ungraded: 0 }, groupTasks: { onTime: 0, dated: 0, needed: 3, used: false }, open: null, review: null, canReview: true, canDecide: true, fixed: true, ...over });
    stubCommissionRpc({ kpiScores: { cycleStart: CYCLE, cycleEnd: "2027-09-30", cycles, cutsFrom: CYCLE, level: "all", standing: { isOver: true, questionsUntil: "2027-10-07", decider: ana }, people: [
      person("1", "Al"), person("2", "Bo", { score: 20, review: "to_agree" }), person("3", "Cy", { score: 10, review: "to_decide" }), person("4", "Di", { score: null, reason: "few_grades", open: "to_type", fixed: false }),
    ] } });
    show(<ScoresTab />);
    expect(await screen.findByText("Still open: 1 to type, 2 in the lowest row.")).toBeInTheDocument();
    expect(screen.getAllByRole("row").slice(1).map((row) => row.textContent.match(/(Al|Bo|Cy|Di)/)[0])).toEqual(["Di", "Bo", "Cy", "Al"]);
    expect(screen.getByText("To agree")).toBeInTheDocument();
    expect(screen.getByText("Lowest row")).toBeInTheDocument();
  });
});
