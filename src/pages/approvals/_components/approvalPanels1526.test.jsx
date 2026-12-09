import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/support";
import { APPROVAL_TYPES } from "./approvalTypes";
import { GroupTaskSlot } from "./GroupTaskSlot";
import { TaskSlot } from "./TaskSlot";

const reads = vi.hoisted(() => ({ ratings: vi.fn(), task: vi.fn() }));
vi.mock("../../../services/approvalService", () => ({ approvalService: { groupTaskRatings: reads.ratings } }));
vi.mock("../../../services/taskService", () => ({ taskService: { getTaskById: reads.task } }));

/**
 * What the review panel shows HR on the steps found blind in the #1526 trial: a Group Task's members and ratings,
 * a task's head grade, and the Offset hours HR may lower.
 */
beforeEach(() => {
  reads.ratings.mockReset();
  reads.task.mockReset();
});

describe("Group Task panel", () => {
  const item = { recordId: "g1", stepKey: "verify", title: "Trade show stand" };

  it("shows each member's work and grade, the average and the brief", async () => {
    reads.ratings.mockResolvedValue({
      description: "Build the stand for the fair.",
      members: [
        { id: "m1", name: "Ana", task_description: "Banners", grade: 4, grade_remarks: "Neat" },
        { id: "m2", name: "Ben", task_description: "Booth", grade: 5, grade_remarks: null },
      ],
    });
    renderWithProviders(<GroupTaskSlot item={item} />);
    expect(await screen.findByText("Member evaluations · 2")).toBeInTheDocument();
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("Banners")).toBeInTheDocument();
    expect(screen.getByText("“Neat”")).toBeInTheDocument();
    expect(screen.getByText("4.5 / 5")).toBeInTheDocument();
    expect(screen.getByText("Build the stand for the fair.")).toBeInTheDocument();
    expect(reads.ratings).toHaveBeenCalledWith("g1");
  });

  it("says where to look when the members cannot be read", async () => {
    reads.ratings.mockRejectedValue(new Error("You cannot see this Group Task."));
    renderWithProviders(<GroupTaskSlot item={item} />);
    expect(await screen.findByText("The members could not be loaded. Open the Group Task to see them.")).toBeInTheDocument();
  });
});

describe("Task panel", () => {
  it("shows HR the head's grade and remarks", async () => {
    reads.task.mockResolvedValue({ id: "t1", grade: 4, remarks: "Done on time.", evaluatedByName: "Hana Head" });
    renderWithProviders(<TaskSlot item={{ recordId: "t1", stepKey: "verify", ref: "14 Jul 2026", title: "Checking of forms" }} />);
    expect(await screen.findByText("Grade 4 of 5")).toBeInTheDocument();
    expect(screen.getByText("by Hana Head")).toBeInTheDocument();
    expect(screen.getByText("Done on time.")).toBeInTheDocument();
  });

  it("reads nothing more at the head's own step", () => {
    renderWithProviders(<TaskSlot item={{ recordId: "t1", stepKey: "grade", ref: "14 Jul 2026", title: "Checking of forms" }} />);
    expect(screen.queryByText("Head grade")).not.toBeInTheDocument();
    expect(reads.task).not.toHaveBeenCalled();
  });
});

describe("Offset", () => {
  it("lets HR approve fewer hours, and a yes still needs nothing more", () => {
    const { AnswerDetail, oneClick } = APPROVAL_TYPES.offset_leave;
    expect(oneClick).toEqual(["approved"]);
    renderWithProviders(<AnswerDetail stepKey="hr" value={{}} onChange={() => {}} />);
    expect(screen.getByLabelText("Approved hours")).toBeInTheDocument();
  });

  it("asks the department head for nothing more", () => {
    const { AnswerDetail } = APPROVAL_TYPES.offset_leave;
    const { container } = renderWithProviders(<AnswerDetail stepKey="head" value={{}} onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Verify's confirmation", () => {
  it("says Verified for a task and a Group Task", () => {
    expect(APPROVAL_TYPES.task.stepDone.verify.approved).toBe("Verified.");
    expect(APPROVAL_TYPES.group_task.stepDone.verify.approved).toBe("Verified.");
  });
});
