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
vi.mock("../services/groupTaskService", () => ({ groupTaskService: { getGroupTaskById: vi.fn(), changeEvaluator: vi.fn(), sendToEvaluation: vi.fn(), reopenGroupTask: vi.fn() } }));
vi.mock("../services/employeeService", () => ({ employeeService: { getAllEmployees: vi.fn(async () => []) } }));
vi.mock("../services/leadSourceService", () => ({ leadSourceService: { getActiveLeadSources: vi.fn(async () => []), getAllLeadSources: vi.fn(async () => []) } }));
vi.mock("../pages/group-tasks/_components/GroupTaskDetailModal", () => ({
  default: ({ isHead, onChangeEvaluator, onSendToEvaluation, onReopen }) =>
    isHead ? (
      <>
        <button onClick={() => onChangeEvaluator("ben-1")}>Give it to Ben</button>
        <button onClick={onSendToEvaluation}>Send to evaluation</button>
        <button onClick={onReopen}>Reopen</button>
      </>
    ) : null,
}));

const task = { id: TASK_ID, title: "A task", created_by: "hr-1", evaluator_id: "head-1", members: [], status: "AWAITING_EVALUATION" };
const Address = () => <output>{useLocation().search}</output>;

const press = async (name) => {
  renderWithProviders(
    <MemoryRouter initialEntries={[`/group-tasks?open=group-task:${TASK_ID}`]}><GlobalDetailManager /><Address /></MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name }));
};
const handOver = () => press("Give it to Ben");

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

describe("GlobalDetailManager: sending a Group Task early, and reopening one on hold", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    groupTaskService.getGroupTaskById.mockResolvedValue(task);
    groupTaskService.sendToEvaluation.mockResolvedValue(task);
    groupTaskService.reopenGroupTask.mockResolvedValue(task);
  });

  it("sends it to its evaluator and keeps the window open", async () => {
    await press("Send to evaluation");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Sent to the evaluator."));
    expect(groupTaskService.sendToEvaluation).toHaveBeenCalledWith(TASK_ID, "head-1");
    expect(screen.getByRole("status")).toHaveTextContent("open=");
  });

  it("reopens it, and closes the window for a head who could only open it while it was on hold", async () => {
    groupTaskService.reopenGroupTask.mockImplementation(async () => {
      groupTaskService.getGroupTaskById.mockRejectedValue({ code: "PGRST116", message: "0 rows" });
    });
    await press("Reopen");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Group Task reopened. You are no longer on this Group Task."),
    );
    expect(groupTaskService.reopenGroupTask).toHaveBeenCalledWith(TASK_ID);
    await waitFor(() => expect(screen.getByRole("status")).toBeEmptyDOMElement());
  });

  it.each([["Send to evaluation", "sendToEvaluation"], ["Reopen", "reopenGroupTask"]])("%s says why when it is refused", async (button, method) => {
    groupTaskService[method].mockRejectedValue(new Error("Not this one."));
    await press(button);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Not this one."));
  });
});
