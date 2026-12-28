import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import SplitBoard from "./SplitBoard";
import { computationSplit } from "./poolSplit";
import { computationZoom } from "./zoom/splitZoom";
import { computeCommission } from "../../../utils/commissionComputation";

const values = {
  contractValue: 1000000, vatPercent: 12, withholdingPercent: 8, poolPercent: 1,
  departments: [
    { key: "sales", name: "Sales", percent: 50, parts: [{ key: "deal_owner", label: "Deal Owner", percent: 100, names: ["Agent One"] }] },
    { key: "operations", name: "Operations", percent: 50, parts: [{ key: "p1", label: "Operations Manager", percent: 100, names: [] }] },
  ],
};
const board = (over) => {
  const result = computeCommission(values);
  const split = computationSplit(result);
  return <SplitBoard split={split} model={computationZoom(split, result, values)} {...over} />;
};

describe.each([["not measured", 0], ["phone", 360], ["tablet", 700], ["desktop", 1100]])("the board (%s)", (_, width) => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback) { this.callback = callback; }
      observe() { this.callback([{ contentRect: { width } }]); }
      disconnect() {}
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lists every department under the figure, whichever is followed", () => {
    render(board());
    expect(screen.getByRole("region", { name: "How the commission is worked out" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Sales" })).toHaveTextContent("Deal Owner₱4,107.1");
    expect(screen.getByRole("region", { name: "Operations" })).toHaveTextContent("Operations Manager₱4,107.1");
  });

  it("follows the part someone types in", () => {
    render(board({ partBody: (part) => <input aria-label={part.label} /> }));
    const figure = screen.getByRole("region", { name: "How the commission is worked out" });
    expect(within(figure).getByText(/^Agent One: ₱4,107/)).toBeInTheDocument();
    fireEvent.focus(screen.getByLabelText("Operations Manager"));
    expect(within(figure).getByText(/^Operations Manager: ₱4,107/)).toBeInTheDocument();
  });
});

it("says so when no department shares the pool", () => {
  render(board({ split: { departments: [] }, model: { departments: [] } }));
  expect(screen.getByText("No Commission Department has a share yet.")).toBeInTheDocument();
});
