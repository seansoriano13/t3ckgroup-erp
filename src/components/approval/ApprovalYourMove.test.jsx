import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";

import { renderWithProviders } from "@/test/support";

const forRecord = vi.fn();
vi.mock("@/services/approvalService", () => ({
  approvalService: { mode: vi.fn(async () => "live"), forRecord: (...args) => forRecord(...args) },
}));

import ApprovalYourMove from "./ApprovalYourMove";

const STEPS = [
  { key: "head", word: "Head" },
  { key: "hr", word: "HR" },
];
const LINES = { done: "Approved.", returned: "Sent back.", declined: "Declined. They have been told.", cancelled: "Cancelled.", asked: {}, waiting: { default: "Waiting for HR." } };
const answer = (step, verdict) => ({ step, answer: verdict, by_name: "Ann" });

const draw = (approval, props) => {
  forRecord.mockResolvedValue({ can_answer: false, current_step: 1, steps: STEPS, answers: [], ...approval });
  renderWithProviders(<ApprovalYourMove type="t" recordId="r1" lines={LINES} movesAt={() => []} {...props} />);
};
const step = (name) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

describe("ApprovalYourMove: a request that ended without a yes", () => {
  beforeEach(() => forRecord.mockReset());

  it("says Declined on the step that declined it, and waits for nobody", async () => {
    draw({ state: "declined", answers: [answer("head", "declined")] }, { answerWord: { approved: "Approved", declined: "Declined" } });

    expect(await screen.findByText("Declined. They have been told.")).toBeInTheDocument();
    expect(step("Head")).toHaveTextContent(/Declined by Ann.*Declined$/);
    expect(step("HR")).toHaveTextContent(/^HRNot reached$/);
    expect(screen.queryByText("Waiting")).not.toBeInTheDocument();
    expect(screen.queryByText(/signed$/)).not.toBeInTheDocument();
  });

  it("keeps Done on the step before the one that sent it back, in the type's own word", async () => {
    draw({ state: "returned", current_step: 2, answers: [answer("head", "approved"), answer("hr", "returned")] }, { answerWord: { returned: "Sent back" } });

    expect(await screen.findByText("Sent back.")).toBeInTheDocument();
    expect(step("Head")).toHaveTextContent(/Done$/);
    expect(step("HR")).toHaveTextContent(/Sent back by Ann.*Sent back$/);
  });

  it("shows no Waiting on a cancelled request", async () => {
    draw({ state: "cancelled" });

    expect(await screen.findByText("Cancelled.")).toBeInTheDocument();
    expect(screen.queryByText("Waiting")).not.toBeInTheDocument();
    expect(screen.queryByText(/signed$/)).not.toBeInTheDocument();
  });

  it("still counts and names every step while it waits, and once it is approved", async () => {
    draw({ state: "waiting", current_step: 2, answers: [answer("head", "approved")] });

    expect(await screen.findByText("1 of 2 signed")).toBeInTheDocument();
    expect(step("Head")).toHaveTextContent(/Done$/);
    expect(step("HR")).toHaveTextContent(/WaitingNow$/);
  });
});
