import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import toast from "react-hot-toast";
import { renderWithProviders } from "../test/support";
import GlobalDetailManager from "./GlobalDetailManager";
import { groupTaskService } from "../services/groupTaskService";

/**
 * Handing a Group Task's rating to someone else. The picker is the window's own and tested there; what broke was
 * this manager never handing the window the means to save it, so the window's real rule decides here who gets it.
 */
const TASK_ID = "33333333-3333-4333-8333-333333333333";
const mockUser = { id: "head-1", name: "Department Head", is_head: true, isHead: true };

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
vi.mock("../services/groupTaskService", () => ({ groupTaskService: { getGroupTaskById: vi.fn(), changeEvaluator: vi.fn() } }));
vi.mock("../services/employeeService", () => ({ employeeService: { getAllEmployees: vi.fn(async () => []) } }));
vi.mock("../services/leadSourceService", () => ({ leadSourceService: { getActiveLeadSources: vi.fn(async () => []), getAllLeadSources: vi.fn(async () => []) } }));
vi.mock("../pages/group-tasks/_components/GroupTaskDetailModal", () => ({
  default: ({ isHead, onChangeEvaluator }) => (isHead ? <button onClick={() => onChangeEvaluator("ben-1")}>Give it to Ben</button> : null),
}));

const task = { id: TASK_ID, title: "A task", created_by: "hr-1", evaluator_id: "head-1", members: [], status: "AWAITING_EVALUATION" };
const Address = () => <output>{useLocation().search}</output>;

const handOver = async () => {
  renderWithProviders(
    <MemoryRouter initialEntries={[`/group-tasks?open=group-task:${TASK_ID}`]}><GlobalDetailManager /><Address /></MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Give it to Ben" }));
};

describe("GlobalDetailManager: a head hands a Group Task's rating on", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    groupTaskService.getGroupTaskById.mockResolvedValue(task);
    groupTaskService.changeEvaluator.mockResolvedValue(undefined);
  });

  it("saves the new evaluator and keeps the window open while the head is still on the task", async () => {
    await handOver();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Evaluator changed."));
    expect(groupTaskService.changeEvaluator).toHaveBeenCalledWith(TASK_ID, "ben-1", "head-1");
    expect(screen.getByRole("status")).toHaveTextContent(`open=group-task:${TASK_ID}`);
  });

  it("closes the window when the head can no longer open the task", async () => {
    groupTaskService.changeEvaluator.mockImplementation(async () => {
      groupTaskService.getGroupTaskById.mockRejectedValue({ code: "PGRST116", message: "0 rows" });
    });
    await handOver();

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Evaluator changed. You are no longer on this Group Task."),
    );
    await waitFor(() => expect(screen.getByRole("status")).toBeEmptyDOMElement());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says why when the database refuses, and leaves the window open", async () => {
    groupTaskService.changeEvaluator.mockRejectedValue({ code: "P0001", message: "The evaluator of this Group Task can no longer be changed." });
    await handOver();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The evaluator of this Group Task can no longer be changed."));
    expect(screen.getByRole("status")).toHaveTextContent("open=");
  });
});
