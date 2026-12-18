import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { renderWithProviders } from "../test/support";
import GlobalDetailManager from "./GlobalDetailManager";
import { groupTaskService } from "../services/groupTaskService";

const TASK_ID = "33333333-3333-4333-8333-333333333333";
const mockUser = { id: "plain-1", name: "Plain Evaluator" };

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
vi.mock("../services/groupTaskService", () => ({ groupTaskService: { getGroupTaskById: vi.fn() } }));
vi.mock("../services/employeeService", () => ({ employeeService: { getAllEmployees: vi.fn(async () => []) } }));
vi.mock("../services/leadSourceService", () => ({ leadSourceService: { getActiveLeadSources: vi.fn(async () => []), getAllLeadSources: vi.fn(async () => []) } }));
vi.mock("../pages/group-tasks/_components/GroupTaskDetailModal", () => ({
  default: ({ onOpenRateModal }) => <button onClick={onOpenRateModal}>Rate</button>,
}));
vi.mock("../pages/group-tasks/_components/RateEmployeesModal", () => ({
  default: ({ isOpen }) => (isOpen ? <p>The rating form</p> : null),
}));

const open = async (evaluatorId) => {
  groupTaskService.getGroupTaskById.mockResolvedValue({
    id: TASK_ID, title: "A task", created_by: "head-1", evaluator_id: evaluatorId, members: [], status: "AWAITING_EVALUATION",
  });
  renderWithProviders(
    <MemoryRouter initialEntries={[`/group-tasks?open=group-task:${TASK_ID}`]}><GlobalDetailManager /></MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Rate" }));
};

describe("GlobalDetailManager: who can open the rating form", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens it for the evaluator, even a plain employee", async () => {
    await open("plain-1");
    expect(await screen.findByText("The rating form")).toBeInTheDocument();
  });

  it("does not open it for someone who is neither the evaluator nor a manager", async () => {
    await open("someone-else");
    expect(screen.queryByText("The rating form")).not.toBeInTheDocument();
  });
});
