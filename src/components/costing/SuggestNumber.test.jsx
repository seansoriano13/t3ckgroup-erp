import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";

import Suggestable from "./SuggestNumber";
import { ABC_MODE, COSTING_BAND, COSTING_TIER } from "../../constants/costing";
import { costingMatrixService } from "../../services/costingMatrixService";
import { renderWithProviders, setupUser } from "@/test/support";

vi.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "e1" } }) }));
vi.mock("../../hooks/useEmployees", () => ({ useEmployees: () => ({ data: [{ id: "e2", name: "Sample Sales" }, { id: "e3", name: "Sample Management" }] }) }));

const TABLE = "costing_component_costs";
const figure = { table: TABLE, rowId: "p1", column: "acquire_unit" };
const open = (id, amount, by, over = {}) => ({ id, table_name: TABLE, row_id: "p1", column_name: "acquire_unit", amount, was: 5000, reason: `Reason ${id}`, suggested_by: by, suggested_at: `2026-12-2${id}T01:00:00Z`, ...over });
const matrixOf = (over) => ({
  matrixId: "m1",
  tier: COSTING_TIER.CLOSED_BOOK,
  bands: [COSTING_BAND.SALES],
  abc: { mode: ABC_MODE.BY_LINE },
  offer: { mode: ABC_MODE.BY_LINE },
  tenderLines: [{ id: "l1", quantity: 1, components: [{ id: "p1", tender_line_id: "l1", quantity: 2, acquire_unit: 5000 }] }],
  costRows: [],
  suggestions: [],
  ...over,
});
const draw = (matrix, props) => {
  const writes = { refresh: vi.fn().mockResolvedValue(undefined) };
  renderWithProviders(
    <Suggestable matrix={matrix} figure={figure} name="Acquire 1.1" writes={writes} {...props}>
      <span>5,000.00</span>
    </Suggestable>,
  );
  return writes;
};
const suggestButton = () => screen.queryByRole("button", { name: "Suggest a number for Acquire 1.1" });

describe("Suggest a number (#1993)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("offers Suggest to someone who sees the figure and may not change it, and to nobody else", () => {
    const cases = [
      [matrixOf(), true],
      [matrixOf({ bands: [COSTING_BAND.PURCHASING] }), false],
      [matrixOf({ tier: COSTING_TIER.PRICE }), false],
      [matrixOf({ bidDecision: { verdict: "go" }, bands: [], allBands: [COSTING_BAND.SALES] }), false],
    ];
    for (const [matrix, shown] of cases) {
      const { unmount } = renderWithProviders(
        <Suggestable matrix={matrix} figure={figure} name="Acquire 1.1" writes={{ refresh: vi.fn() }}>
          <span>5,000.00</span>
        </Suggestable>,
      );
      expect(Boolean(suggestButton())).toBe(shown);
      unmount();
    }
  });

  it("is the box alone for a row that is not made yet", () => {
    draw(matrixOf(), { figure: null });
    expect(screen.getByText("5,000.00")).toBeInTheDocument();
    expect(screen.queryByTestId("suggest-number")).toBeNull();
  });

  it("sends a number, a reason and a file, then reads the sheet again", async () => {
    const send = vi.spyOn(costingMatrixService, "suggestNumber").mockResolvedValue(undefined);
    const user = setupUser();
    const writes = draw(matrixOf());
    await user.click(suggestButton());
    const button = screen.getByRole("button", { name: "Send suggestion" });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/^Number/), "4,500.50");
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/^Why/), "Lower quote");
    const file = new File(["x"], "quote.pdf", { type: "application/pdf" });
    await user.upload(document.querySelector("input[type=file]"), file);
    expect(screen.getByText("quote.pdf")).toBeInTheDocument();
    await user.click(button);
    expect(send).toHaveBeenCalledWith(figure, { amount: 4500.5, reason: "Lower quote", file }, "e1");
    await waitFor(() => expect(writes.refresh).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Send suggestion" })).toBeNull();
  });

  it("says when what was typed is not a number, and keeps the form open on a refusal", async () => {
    vi.spyOn(costingMatrixService, "suggestNumber").mockRejectedValue(new Error("costing_suggest: that is already the figure"));
    const user = setupUser();
    draw(matrixOf());
    await user.click(suggestButton());
    await user.type(screen.getByLabelText(/^Number/), "about 5");
    expect(screen.getByRole("alert")).toHaveTextContent("Type a number, zero or more.");
    await user.clear(screen.getByLabelText(/^Number/));
    await user.type(screen.getByLabelText(/^Number/), "5000");
    await user.type(screen.getByLabelText(/^Why/), "Same");
    await user.click(screen.getByRole("button", { name: "Send suggestion" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("that is already the figure");
    expect(screen.getByLabelText(/^Why/)).toHaveValue("Same");
  });

  it("shows the owner both numbers and the total for each suggestion, newest first, and Use it sends the figure they saw", async () => {
    const use = vi.spyOn(costingMatrixService, "useSuggestion").mockResolvedValue(undefined);
    const user = setupUser();
    const writes = draw(matrixOf({ bands: [COSTING_BAND.PURCHASING], suggestions: [open(1, 4600, "e2"), open(2, 4700, "e3", { was: 4000 })] }));
    expect(suggestButton()).toBeNull();
    await user.click(screen.getByRole("button", { name: "2 suggested for Acquire 1.1" }));
    const [newest, older] = screen.getAllByTestId("suggestion");
    expect(newest).toHaveTextContent("Sample Management");
    expect(newest).toHaveTextContent("The figure changed since this was suggested. It was ₱4,000.00.");
    expect(older).toHaveTextContent("Sample Sales");
    expect(older).toHaveTextContent("₱4,600.00");
    expect(older).toHaveTextContent("₱5,000.00");
    expect(older).toHaveTextContent("Reason 1");
    expect(within(older).getByTestId("suggestion-total")).toHaveTextContent("Acquire total would be ₱9,200.00 (now ₱10,000.00)");
    await user.click(within(older).getByRole("button", { name: "Use it" }));
    expect(use).toHaveBeenCalledWith(1, 5000);
    await waitFor(() => expect(writes.refresh).toHaveBeenCalled());
  });

  it("Keep mine answers that one suggestion", async () => {
    const keep = vi.spyOn(costingMatrixService, "keepSuggestion").mockResolvedValue(undefined);
    const user = setupUser();
    draw(matrixOf({ bands: [COSTING_BAND.PURCHASING], suggestions: [open(1, 4600, "e2")] }));
    await user.click(screen.getByRole("button", { name: "1 suggested for Acquire 1.1" }));
    await user.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(keep).toHaveBeenCalledWith(1);
  });

  it("lets someone who can't answer read the open ones, with no buttons, and still suggest", async () => {
    const user = setupUser();
    draw(matrixOf({ suggestions: [open(1, 4600, "e2")] }));
    expect(suggestButton()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1 suggested for Acquire 1.1" }));
    expect(screen.getByTestId("suggestion")).toHaveTextContent("Reason 1");
    expect(screen.queryByRole("button", { name: "Use it" })).toBeNull();
  });
});
