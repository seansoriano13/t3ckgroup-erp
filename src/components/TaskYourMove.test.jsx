import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";

import { renderWithProviders } from "@/test/support";

const forRecord = vi.fn();
vi.mock("@/services/approvalService", () => ({
  approvalService: { mode: vi.fn(async () => "live"), forRecord: (...args) => forRecord(...args) },
}));

import TaskYourMove from "./TaskYourMove";

const STEPS = [
  { key: "grade", word: "Grade" },
  { key: "verify", word: "Verify" },
];
const waitingAt = (step) => ({ state: "waiting", can_answer: true, current_step: step, steps: STEPS, answers: [] });

const card = (props) => (
  <TaskYourMove
    task={{ id: "t1" }}
    enabled
    gradeWork={<p>Grade picker</p>}
    onGrade={vi.fn()}
    onReturn={vi.fn()}
    onVerify={vi.fn()}
    {...props}
  />
);

describe("TaskYourMove: the grade work sits inside the Grade step", () => {
  beforeEach(() => forRecord.mockReset());

  it("shows the grade picker above Approve and Return when the head is asked to grade", async () => {
    forRecord.mockResolvedValue(waitingAt(1));
    renderWithProviders(card({ gradeReady: false }));
    expect(await screen.findByText("Grade picker")).toBeInTheDocument();
    const approve = screen.getByRole("button", { name: /Approve with the grade picked/ });
    expect(approve).toBeDisabled();
    expect(screen.getByRole("button", { name: /Return/ })).toBeInTheDocument();
    // The picker comes before the buttons.
    expect(screen.getByText("Grade picker").compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("leaves the grade picker out at HR's Verify step", async () => {
    forRecord.mockResolvedValue(waitingAt(2));
    renderWithProviders(card({ gradeReady: true }));
    expect(await screen.findByText("Verify this task, or return it.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verify" })).toBeInTheDocument();
    expect(screen.queryByText("Grade picker")).not.toBeInTheDocument();
  });
});
