import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";

import { stubRpc } from "@/test/msw/server";
import { renderWithProviders, setupUser } from "@/test/support";
import StillTime from "./StillTime";

const steps = (shipping) => [
  { step: "award", done: false, orders: 6, usual: 10, slow: 15, typed: null },
  { step: "shipping", done: false, orders: 4, usual: null, slow: null, typed: shipping },
];
const estimate = (more = {}) => ({
  as_of: "2026-03-01",
  deadline: "2026-06-01",
  days_left: 92,
  kind: "import",
  parts_unsaid: 0,
  steps: steps(null),
  usual_total: 10,
  slow_total: 15,
  unknown_steps: 1,
  verdict: "unknown",
  ...more,
});
const writes = { busy: false, run: (work) => work() };
const mount = (answer, decided = false) => {
  stubRpc("costing_still_time", () => answer);
  return renderWithProviders(<StillTime opportunityId="sor" matrixId="matrix" decided={decided} writes={writes} nameOf={() => "Ana Cruz"} />);
};

describe("Is there still time? on the Bid Decision (#1990)", () => {
  it("types a step's days with a reason", async () => {
    const typed = vi.fn(() => null);
    stubRpc("costing_type_bid_time_step", typed);
    mount({ now: estimate(), seen: null, can_type: true });
    const user = setupUser();

    expect(await screen.findByText("Can't say yet")).toBeInTheDocument();
    expect(screen.getByText("Not enough past orders (4 so far, 5 needed).")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Type the days for Shipping" }));
    await user.type(screen.getByLabelText("Days for Shipping"), "30");
    expect(screen.getByRole("button", { name: "Save days" })).toBeDisabled();
    await user.type(screen.getByLabelText("Reason for the Shipping days"), "Asked the forwarder");
    await user.click(screen.getByRole("button", { name: "Save days" }));

    await waitFor(() => expect(typed).toHaveBeenCalledWith({ p_matrix_id: "matrix", p_step: "shipping", p_days: 30, p_reason: "Asked the forwarder" }));
  });

  it("opens on what the decision saw, with today's numbers a tap away", async () => {
    const seen = estimate({ verdict: "enough", unknown_steps: 0, steps: steps({ days: 30, reason: "Asked the forwarder", by: "u1" }) });
    mount({ now: estimate({ verdict: "not_enough", usual_total: 100 }), seen, can_type: true }, true);
    const user = setupUser();

    expect(await screen.findByText("Enough time")).toBeInTheDocument();
    expect(screen.getByTestId("still-time-as-of")).toHaveTextContent("when the decision was taken");
    expect(screen.queryByRole("button", { name: /Type the days/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show today's" }));
    expect(screen.getByText("Not enough time")).toBeInTheDocument();
  });

  it("shows nothing to someone who doesn't read the Bid Decision", async () => {
    const answered = vi.fn(() => null);
    stubRpc("costing_still_time", answered);
    renderWithProviders(<StillTime opportunityId="sor" matrixId="matrix" decided={false} writes={writes} nameOf={() => null} />);
    await waitFor(() => expect(answered).toHaveBeenCalled());
    expect(screen.queryByTestId("still-time")).not.toBeInTheDocument();
  });
});
