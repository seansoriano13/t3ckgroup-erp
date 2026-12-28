import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { NOTIFICATION_TARGETS } from "../../../utils/notificationTargets";
import KpiScore from "./KpiScore";
import ScoresTab from "./ScoresTab";

const cycles = [{ start: "2026-10-01", end: "2027-03-31" }, { start: "2026-04-01", end: "2026-09-30" }];
const CYCLE = "2026-04-01";
const ana = { id: "a-1", name: "Ana First" };
const standing = (overrides) => ({
  source: "computed", fixed: false, open: null, isOver: true, questionsUntil: "2026-10-07", decider: ana,
  canDecide: false, canQuestion: false, question: null, answer: null, history: [], ...overrides,
});
const score = (standingOverrides, overrides) => ({
  employee: { id: "e-1", name: "Dina Owner" }, isMine: true, cycles, cycleStart: CYCLE, cycleEnd: "2026-09-30",
  score: 74, reason: null, gradesHalf: 74, onTimeHalf: null, grades: { count: 5, needed: 5, ungraded: 0 },
  groupTasks: { onTime: 0, dated: 0, needed: 3, used: false, notYet: 0, onHold: 0, noRecord: 0 }, tasks: [],
  standing: standing(standingOverrides), ...overrides,
});
const NO_SCORE = { score: null, reason: "head", isMine: false };
const QUESTION = { note: "Why 74?", at: "2026-10-02T03:00:00Z" };

const show = (ui, path = "/") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const block = async () => within(await screen.findByRole("region", { name: "Deciding this score" }));
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const argsOf = (calls, name) => calls.find((c) => c.name === name)?.args;

describe("their own score", () => {
  it("takes one question, until the day shown", async () => {
    const calls = stubCommissionRpc({ kpiScore: score({ canQuestion: true }) });
    show(<KpiScore />);
    const section = await block();
    expect(section.getByText("This score is fixed after Oct 7, 2026. Until then, a late grade still counts.")).toBeInTheDocument();
    expect(section.getByText("If something looks wrong, you can send one question until Oct 7, 2026.")).toBeInTheDocument();
    fireEvent.click(section.getByRole("button", { name: "Ask about this score" }));
    const send = section.getByRole("button", { name: "Send question" });
    expect(send).toBeDisabled();
    type("Your question", "  One grade is missing ");
    fireEvent.click(send);
    await waitFor(() => expect(argsOf(calls, "commission_question_kpi_score")).toEqual({ p_cycle: CYCLE, p_note: "One grade is missing" }));
  });

  it("shows the question, its answer and every step from old to new, and nothing to press after", async () => {
    stubCommissionRpc({
      kpiScore: score({
        source: "changed", fixed: true, question: QUESTION, answer: { note: "You are right", at: "2026-10-03T03:00:00Z", by: ana },
        history: [
          { action: "questioned", old: null, new: null, note: "Why 74?", at: "2026-10-02T03:00:00Z", by: { id: "e-1", name: "Dina Owner" } },
          { action: "changed", old: 74, new: 80, note: "You are right", at: "2026-10-03T03:00:00Z", by: ana },
          { action: "fixed", old: null, new: 80, note: null, at: "2026-10-07T16:00:00Z", by: null },
          { action: "changed", old: 80, new: 81, note: "A slip", at: "2026-10-09T03:00:00Z", by: ana },
        ],
      }, { score: 81 }),
    });
    show(<KpiScore />);
    const section = await block();
    expect(section.getByText("This score is fixed. Later grades and tasks don't move it.")).toBeInTheDocument();
    expect(section.getByText("Why 74?")).toBeInTheDocument();
    expect(section.getByText("Ana First answered, Oct 3, 2026")).toBeInTheDocument();
    expect(section.getByText("Oct 3, 2026 · Ana First · changed 74 to 80")).toBeInTheDocument();
    expect(section.getByText("Oct 8, 2026 · The app · fixed at 80")).toBeInTheDocument();
    expect(section.getByText("Oct 9, 2026 · Ana First · changed 80 to 81: A slip")).toBeInTheDocument();
    expect(section.queryByRole("button")).not.toBeInTheDocument();
  });

  it("tells a head who types it, with the facts and no score", async () => {
    stubCommissionRpc({ kpiScore: score({ source: null, open: "to_type", canQuestion: true }, { score: null, reason: "head" }) });
    show(<KpiScore />);
    expect(await screen.findByText("A head's score is typed by Ana First")).toBeInTheDocument();
    expect(screen.getByText("No score yet")).toBeInTheDocument();
    const section = await block();
    expect(section.getByText("Ana First will type your score.")).toBeInTheDocument();
    fireEvent.click(section.getByRole("button", { name: "Ask about this score" }));
    expect(section.getByText(/You have no score yet. Ana First reads this before typing it/)).toBeInTheDocument();
  });

  it("points to the cycle that just ended, and opens the one a notification names", async () => {
    const calls = stubCommissionRpc({ kpiScore: score({ isOver: false }, { cycleStart: "2026-10-01", before: { start: CYCLE, end: "2026-09-30", questionsUntil: "2026-10-07" } }) });
    const { unmount } = show(<KpiScore />);
    expect(await screen.findByText(/You can ask about your score for Apr to Sep 2026 until Oct 7, 2026/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Deciding this score" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    await waitFor(() => expect(calls.filter((c) => c.name === "commission_kpi_score").at(-1).args).toEqual({ p_cycle: CYCLE }));
    unmount();
    calls.length = 0;
    let path;
    NOTIFICATION_TARGETS.KPI_SCORE_READY.target({ notif: { reference_id: CYCLE }, navigate: (to) => (path = to) });
    expect(path).toBe("/sors/commission/mine?cycle=2026-04-01");
    show(<KpiScore listLink />, path);
    await waitFor(() => expect(argsOf(calls, "commission_kpi_score")).toEqual({ p_cycle: CYCLE }));
  });
});

describe("the Final Approver who decides", () => {
  it("types a whole number with a reason, beside the facts", async () => {
    const calls = stubCommissionRpc({ kpiScore: score({ source: null, open: "to_type", canDecide: true }, NO_SCORE) });
    show(<KpiScore employeeId="e-1" />);
    const section = await block();
    expect(section.getByText("This score is yours to type.")).toBeInTheDocument();
    expect(screen.getByText("5 grades")).toBeInTheDocument();
    const save = section.getByRole("button", { name: "Save score" });
    type("Reason", "Good results");
    for (const bad of ["", "101", "70.5", "-1"]) {
      type("Score, 0 to 100", bad);
      expect(save, bad).toBeDisabled();
    }
    type("Score, 0 to 100", "60");
    type("Reason", " ");
    expect(save).toBeDisabled();
    type("Reason", "Good results");
    fireEvent.click(save);
    await waitFor(() => expect(argsOf(calls, "commission_set_kpi_score")).toEqual({ p_employee_id: "e-1", p_cycle: CYCLE, p_score: 60, p_reason: "Good results" }));
  });

  it("answers a question and keeps the score, or changes it with the answer as the reason", async () => {
    const open = { kpiScore: score({ open: "question", canDecide: true, question: QUESTION }, { isMine: false }) };
    let calls = stubCommissionRpc(open);
    const { unmount } = show(<KpiScore employeeId="e-1" />);
    await block();
    type("Your answer", "It ended in October");
    fireEvent.click(screen.getByRole("button", { name: "Answer and keep 74" }));
    await waitFor(() => expect(argsOf(calls, "commission_answer_kpi_question")).toEqual({ p_employee_id: "e-1", p_cycle: CYCLE, p_answer: "It ended in October" }));
    expect(argsOf(calls, "commission_set_kpi_score")).toBeUndefined();
    unmount();
    calls = stubCommissionRpc(open);
    show(<KpiScore employeeId="e-1" />);
    await block();
    type("Your answer", "You are right");
    type("Score, 0 to 100", "80");
    fireEvent.click(screen.getByRole("button", { name: "Answer and change score" }));
    await waitFor(() => expect(argsOf(calls, "commission_set_kpi_score")).toMatchObject({ p_score: 80, p_reason: "You are right" }));
  });

  it("can change a fixed score, to another one only", async () => {
    stubCommissionRpc({ kpiScore: score({ fixed: true, canDecide: true }, { isMine: false }) });
    show(<KpiScore employeeId="e-1" />);
    const section = await block();
    fireEvent.click(section.getByRole("button", { name: "Change score" }));
    type("Reason", "A slip");
    expect(section.getByRole("button", { name: "Change score" })).toBeDisabled();
    type("Score, 0 to 100", "75");
    expect(section.getByRole("button", { name: "Change score" })).toBeEnabled();
  });

  it("is the only one with the box", async () => {
    stubCommissionRpc({ kpiScore: score({ source: null, open: "to_type" }, NO_SCORE) });
    show(<KpiScore employeeId="e-1" />);
    const section = await block();
    expect(section.getByText("Waiting for Ana First to type it.")).toBeInTheDocument();
    expect(section.queryByRole("button")).not.toBeInTheDocument();
    expect(section.queryByLabelText("Reason")).not.toBeInTheDocument();
  });
});

describe("the Scores list of an ended cycle", () => {
  const person = (id, name, overrides) => {
    const { score: value, reason, gradesHalf, onTimeHalf, grades, groupTasks } = score();
    return { employee: { id, name, avatarPath: null }, department: "Operations", score: value, reason, gradesHalf, onTimeHalf, grades, groupTasks, source: "computed", fixed: false, open: null, canDecide: true, ...overrides };
  };
  const list = (people, overrides) => ({
    cycleStart: CYCLE, cycleEnd: "2026-09-30", cycles, level: "all", people,
    standing: { isOver: true, questionsUntil: "2026-10-07", decider: ana }, ...overrides,
  });

  it("puts what is open first, the viewer's own to do before the rest", async () => {
    stubCommissionRpc({
      kpiScores: list([
        person("1", "Al Fixed", { fixed: true }), person("2", "Bea Typed", { open: "to_type", score: null, reason: "few_grades" }),
        person("3", "Cy Other", { open: "question", canDecide: false }), person("4", "Di Asked", { open: "question" }), person("5", "Ed Plain"),
      ]),
    });
    show(<ScoresTab />);
    expect(await screen.findByText("Still open: 1 to type, 2 questions.")).toBeInTheDocument();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getByRole("button").textContent)).toEqual(["Di Asked", "Bea Typed", "Cy Other", "Al Fixed", "Ed Plain"]);
    expect(within(rows[0]).getByText("Question")).toBeInTheDocument();
    expect(within(rows[1]).getByText("To type")).toBeInTheDocument();
    expect(within(rows[3]).getByText("Fixed")).toBeInTheDocument();
  });

  it("says when nothing is open and when nobody is set to decide", async () => {
    stubCommissionRpc({ kpiScores: list([person("1", "Al Fixed", { fixed: true })], { standing: { isOver: true, questionsUntil: "2026-10-07", decider: null } }) });
    show(<ScoresTab />);
    expect(await screen.findByText("Nothing is open.")).toBeInTheDocument();
    expect(screen.getByText(/Nobody can type or answer scores yet/)).toBeInTheDocument();
  });

  it("points from the running cycle to what is still open before it", async () => {
    const calls = stubCommissionRpc({
      kpiScores: list([person("1", "Al Plain")], { cycleStart: "2026-10-01", standing: { isOver: false, questionsUntil: "2027-04-07", decider: ana }, before: { start: CYCLE, end: "2026-09-30", toType: 4, questions: 1 } }),
    });
    show(<ScoresTab />);
    expect(await screen.findByText(/Apr to Sep 2026 still has 4 to type, 1 question/)).toBeInTheDocument();
    expect(screen.queryByText("Status")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ name: "commission_kpi_scores", args: { p_cycle: CYCLE } }));
  });

  it("opens the person and cycle a question's notification names", async () => {
    let path;
    NOTIFICATION_TARGETS.KPI_SCORE_QUESTION.target({ notif: { reference_id: `${CYCLE}~e-1` }, navigate: (to) => (path = to) });
    expect(path).toBe("/sors/commission?tab=scores&cycle=2026-04-01&person=e-1");
    const calls = stubCommissionRpc({ kpiScores: list([person("e-1", "Dina Owner")]), kpiScore: score({ open: "question", canDecide: true, question: QUESTION }, { isMine: false }) });
    show(<ScoresTab />, path);
    expect(await within(await screen.findByRole("dialog")).findByText("Why 74?")).toBeInTheDocument();
    expect(argsOf(calls, "commission_kpi_scores")).toEqual({ p_cycle: CYCLE });
    expect(argsOf(calls, "commission_kpi_score")).toEqual({ p_employee_id: "e-1", p_cycle: CYCLE });
    NOTIFICATION_TARGETS.KPI_SCORES_TO_TYPE.target({ notif: { reference_id: CYCLE }, navigate: (to) => (path = to) });
    expect(path).toBe("/sors/commission?tab=scores&cycle=2026-04-01");
  });
});
