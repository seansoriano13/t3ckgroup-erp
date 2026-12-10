import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import TaskFooter from "./TaskFooter.jsx";
import { TASK_STATUS } from "../constants/status.js";

const footer = (status, { moveInCard = null, hrVerified = false, head = true } = {}) => (
  <TaskFooter
    actions={{ onClose: vi.fn(), onHeadReject: vi.fn(), onMarkComplete: vi.fn(), onHrVerify: vi.fn() }}
    permissions={{ canEdit: false, canEvaluate: head, isHr: !head, isManagement: true, isOwner: false }}
    state={{ isEditing: false, isSubmitting: false, task: { status, hrVerified }, canApprove: true, moveInCard }}
  />
);

describe("TaskFooter: the decision buttons live in one place", () => {
  it("keeps Return and Approve when the Your move card does not hold them", () => {
    render(footer(TASK_STATUS.AWAITING_APPROVAL));
    expect(screen.getByRole("button", { name: /Approve/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Return/ })).toBeInTheDocument();
  });

  it("leaves out Return and Approve while the card's Grade step holds them", () => {
    render(footer(TASK_STATUS.AWAITING_APPROVAL, { moveInCard: "grade" }));
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Return/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("leaves out Verify & sign while the card's Verify step holds it", () => {
    const { rerender } = render(footer(TASK_STATUS.COMPLETE, { head: false }));
    expect(screen.getByRole("button", { name: /Verify & sign/ })).toBeInTheDocument();
    rerender(footer(TASK_STATUS.COMPLETE, { head: false, moveInCard: "verify" }));
    expect(screen.queryByRole("button", { name: /Verify & sign/ })).not.toBeInTheDocument();
  });
});
