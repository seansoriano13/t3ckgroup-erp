import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";
import { setupUser } from "@/test/support";
import { kpiScoreService } from "../../../services/kpiScoreService";
import KpiScore from "./KpiScore";
import ScoresTab from "./ScoresTab";
import GradePointsSection from "./GradePointsSection";
import { cycleName } from "./kpiView";

const cycles = [{ start: "2026-10-01", end: "2027-03-31" }, { start: "2026-04-01", end: "2026-09-30" }];
const score = (overrides) => ({
  employee: { id: "e-1", name: "Dina Owner" }, isMine: true, cycles, cutsFrom: "2027-04-01", cycleStart: "2026-10-01", cycleEnd: "2027-03-31",
  score: 70, scoreExact: 70.333333, reason: null, gradesHalf: 74, onTimeHalf: 66.666667,
  grades: { count: 5, needed: 5, ungraded: 1 },
  groupTasks: { onTime: 2, dated: 3, needed: 3, used: true, notYet: 1, onHold: 0, noRecord: 2 },
  tasks: [
    { kind: "group_task", id: "g-1", title: "Stock count", day: "2026-11-20", grade: 5, points: 90, due: "2026-11-20", doneOn: "2026-11-19", timing: "on_time" },
    { kind: "group_task", id: "g-2", title: "Trade show", day: "2026-11-28", due: "2026-11-28", doneOn: "2026-12-01", timing: "late", currentDue: "2026-12-05", moves: [{ from: "2026-11-28", to: "2026-12-05", on: "2026-11-30", by: "Hana Head", counts: false }] },
    { kind: "task", id: "t-1", title: "Price list", day: "2026-11-02", grade: 3, points: 50 },
    { kind: "task", id: "t-2", title: "Ungraded one", day: "2026-11-03" },
  ],
  ...overrides,
});
const listed = (id, name, overrides = {}) => {
  const { score: value, reason, gradesHalf, onTimeHalf, grades, groupTasks } = score(overrides);
  return { employee: { id, name, avatarPath: null }, department: "Operations", score: value, reason, gradesHalf, onTimeHalf, grades, groupTasks };
};
const list = (people, overrides) => ({ cycleStart: "2026-10-01", cycleEnd: "2027-03-31", cycles, level: "all", people, ...overrides });

const show = (ui, path = "/") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const pick = async (name) => {
  const user = setupUser();
  await user.click(await screen.findByRole("combobox", { name: "Cycle" }));
  await user.click(await screen.findByRole("option", { name }));
};

beforeEach(() => vi.restoreAllMocks());

describe("one person's score", () => {
  it("shows the score, its two halves and what is behind them, and says from when it counts", async () => {
    const calls = stubCommissionRpc({ kpiScore: score() });
    show(<KpiScore />);
    const section = within(await screen.findByRole("region", { name: "KPI Score" }));
    expect(await section.findByText("70")).toBeInTheDocument();
    expect(section.getByText("Shown only. Scores count for commission in cycles that start on or after Apr 1, 2027.")).toBeInTheDocument();
    expect(section.getByText("74")).toBeInTheDocument();
    expect(section.getByText("5 grades, 1 not graded yet")).toBeInTheDocument();
    expect(section.getByText("2 of 3")).toBeInTheDocument();
    expect(section.getByText("66.7 out of 100")).toBeInTheDocument();
    expect(section.getByText("Group Tasks not counted for on time: 1 not due yet, 2 with no record of the day it was done.")).toBeInTheDocument();
    const row = (text) => within(section.getByText(text).closest("tr"));
    expect(row("Stock count").getByText("On time")).toBeInTheDocument();
    expect(row("Stock count").getByText("worth 90")).toBeInTheDocument();
    expect(row("Trade show").getByText("Late")).toBeInTheDocument();
    expect(row("Trade show").getByText("Nov 28, 2026")).toBeInTheDocument();
    expect(row("Trade show").getByText("Moved to Dec 5, 2026, too late to count")).toBeInTheDocument();
    expect(row("Price list").getByText("Grade only")).toBeInTheDocument();
    // It has neither a grade nor a Due Date, so it is not behind the score.
    expect(section.queryByText("Ungraded one")).not.toBeInTheDocument();
    expect(calls.find((c) => c.name === "commission_kpi_score").args).toEqual({});
    fireEvent.focus(section.getByText("Moved to Dec 5, 2026, too late to count").parentElement);
    expect(await screen.findByText("Nov 28, 2026 to Dec 5, 2026, moved Nov 30, 2026 by Hana Head (too late to count)")).toBeInTheDocument();
  });

  it("says why there is no score yet", async () => {
    stubCommissionRpc({ kpiScore: score({ score: null, reason: "few_grades", grades: { count: 3, needed: 5, ungraded: 0 }, groupTasks: { onTime: 0, dated: 1, needed: 3, used: false, notYet: 0, onHold: 0, noRecord: 0 }, tasks: [] }) });
    const { unmount } = show(<KpiScore />);
    expect(await screen.findByText("No score yet")).toBeInTheDocument();
    expect(screen.getByText("Needs 5 grades, has 3")).toBeInTheDocument();
    expect(screen.getByText("Not counted: needs 3 dated Group Tasks")).toBeInTheDocument();
    unmount();
    stubCommissionRpc({ kpiScore: score({ score: null, reason: "no_grade_points", gradesHalf: null }) });
    show(<KpiScore />);
    expect(await screen.findByText("What each grade is worth is not set yet")).toBeInTheDocument();
  });

  it("opens a past cycle, of the person named", async () => {
    const calls = stubCommissionRpc({ kpiScore: score({ isMine: false }) });
    show(<KpiScore employeeId="e-1" />);
    await pick("Apr to Sep 2026");
    await waitFor(() => expect(calls.filter((c) => c.name === "commission_kpi_score").at(-1).args).toEqual({ p_employee_id: "e-1", p_cycle: "2026-04-01" }));
    expect(cycleName(cycles[0])).toBe("Oct 2026 to Mar 2027");
  });

  it("gives the way to the list to whoever has one", async () => {
    stubCommissionRpc({ kpiScore: score(), kpiAccess: "people" });
    const { unmount } = show(<KpiScore listLink />);
    expect(await screen.findByText("Your people's scores")).toHaveAttribute("href", "/sors/commission?tab=scores");
    unmount();
    stubCommissionRpc({ kpiScore: score(), kpiAccess: null });
    show(<KpiScore listLink />);
    await screen.findByText("70");
    expect(screen.queryByText(/scores$/)).not.toBeInTheDocument();
  });
});

describe("the Scores list", () => {
  it("lists each person, finds one by name and opens what is behind their score", async () => {
    const calls = stubCommissionRpc({
      kpiScore: score({ isMine: false }),
      kpiScores: list([listed("e-1", "Dina Owner"), listed("e-2", "Sam Support", { score: null, reason: "few_grades", grades: { count: 0, needed: 5, ungraded: 0 } })]),
    });
    show(<ScoresTab />);
    const dina = within((await screen.findByRole("button", { name: "Dina Owner" })).closest("tr"));
    expect(dina.getByText("70")).toBeInTheDocument();
    expect(dina.getByText("2 of 3")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "Sam Support" }).closest("tr")).getByText("No score yet")).toHaveAttribute("title", "Needs 5 grades, has 0");
    fireEvent.change(screen.getByRole("textbox", { name: "Find a person" }), { target: { value: "dina" } });
    expect(screen.queryByRole("button", { name: "Sam Support" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dina Owner" }));
    expect(await within(await screen.findByRole("dialog")).findByText("Stock count")).toBeInTheDocument();
    expect(calls.find((c) => c.name === "commission_kpi_score").args).toEqual({ p_employee_id: "e-1", p_cycle: "2026-10-01" });
  });

  it("asks again for a past cycle, and says when the grade values are not set", async () => {
    const calls = stubCommissionRpc({ kpiScores: list([listed("e-1", "Dina Owner", { score: null, reason: "no_grade_points", gradesHalf: null })]) });
    show(<ScoresTab />);
    expect(await screen.findByText(/No scores yet: a Super Admin has to set what each grade is worth/)).toBeInTheDocument();
    await pick("Apr to Sep 2026");
    await waitFor(() => expect(calls.at(-1)).toEqual({ name: "commission_kpi_scores", args: { p_cycle: "2026-04-01" } }));
  });

  it("tells a head without people who they are, and offers a retry when the scores do not load", async () => {
    stubCommissionRpc({ kpiScores: list([], { level: "people" }) });
    const { unmount } = show(<ScoresTab />);
    expect(await screen.findByText(/You have no people in this cycle/)).toBeInTheDocument();
    unmount();
    stubRpc("commission_kpi_scores", () => {
      throw Object.assign(new Error(), { pgrst: { code: "42501", message: "Only heads, HR and Management can open the scores." } });
    });
    show(<ScoresTab />);
    expect(await screen.findByText("Couldn't load the scores")).toBeInTheDocument();
    expect(screen.queryByText(/Only heads/)).not.toBeInTheDocument();
    stubCommissionRpc({ kpiScores: list([], { level: "people" }) });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/You have no people in this cycle/)).toBeInTheDocument();
  });
});

describe("what each grade is worth", () => {
  it("is empty until a Super Admin types all five", async () => {
    vi.spyOn(kpiScoreService, "getGradePoints").mockResolvedValue([]);
    const calls = stubCommissionRpc();
    show(<GradePointsSection canEdit />);
    expect(await screen.findByText(/The grade values are not set yet, so there are no scores/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit what each grade is worth" }));
    const type = (grade, value) => fireEvent.change(screen.getByLabelText(`Grade ${grade} is worth`), { target: { value } });
    [[5, "90"], [4, "70"], [3, "50"], [2, "30"]].forEach(([grade, value]) => type(grade, value));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    type(1, "101");
    expect(save).toBeDisabled();
    type(1, "0");
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.name === "commission_set_grade_points")?.args).toEqual({
      p_points: [{ grade: 5, points: 90 }, { grade: 4, points: 70 }, { grade: 3, points: 50 }, { grade: 2, points: 30 }, { grade: 1, points: 0 }],
    }));
  });

  it("is read-only for everyone else", async () => {
    vi.spyOn(kpiScoreService, "getGradePoints").mockResolvedValue([{ grade: 5, points: 90 }]);
    show(<GradePointsSection canEdit={false} />);
    expect(await screen.findByText("Grade 5")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
