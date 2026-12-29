import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import Guessed from "./GuessMark";
import { costingMatrixService } from "../../services/costingMatrixService";

vi.mock("../../services/costingMatrixService", () => ({ costingMatrixService: { confirmGuess: vi.fn() } }));

const mark = { table: "costing_component_costs", rowId: "p1", column: "acquire_unit", amount: 5000, canConfirm: true };
const draw = (props) => {
  const writes = { refresh: vi.fn() };
  render(
    <Guessed name="Acquire" writes={writes} {...props}>
      <span>5,000.00</span>
    </Guessed>,
  );
  return writes;
};

describe("the ~ on a round cost (#1992)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is not drawn for a figure with no mark", () => {
    draw({ mark: undefined });
    expect(screen.queryByTestId("guess-mark")).toBeNull();
  });

  it("takes It's right with its source, then reads the sheet again", async () => {
    const user = userEvent.setup();
    const writes = draw({ mark });
    await user.click(screen.getByRole("button", { name: "Looks like a round guess: Acquire" }));
    await user.type(screen.getByLabelText("Source (optional)"), "Price list");
    await user.click(screen.getByRole("button", { name: "It's right" }));
    expect(costingMatrixService.confirmGuess).toHaveBeenCalledWith(mark, "Price list");
    expect(writes.refresh).toHaveBeenCalled();
  });

  it("offers no button to someone who may not change the figure", async () => {
    const user = userEvent.setup();
    draw({ mark: { ...mark, canConfirm: false } });
    await user.click(screen.getByTestId("guess-mark"));
    expect(screen.queryByRole("button", { name: "It's right" })).toBeNull();
    expect(screen.getByText("Whoever may change this figure can say it is right.")).toBeInTheDocument();
  });
});
