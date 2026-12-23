import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import DialBoard from "./DialBoard";
import { computationDial, poolDial } from "./dialModel";
import { computeCommission } from "../../../../utils/commissionComputation";

const dial = (contractValue = 1000000) =>
  computationDial(
    computeCommission({
      contractValue,
      vatPercent: 12,
      withholdingPercent: 8,
      poolPercent: 1,
      departments: [
        { key: "sales", name: "Sales", percent: 50, parts: [{ key: "deal_owner", label: "Deal Owner", percent: 100, names: ["Agent One"] }] },
        { key: "operations", name: "Operations", percent: 50, parts: [{ key: "p1", label: "Operations Manager", percent: 100, names: [] }] },
      ],
    }),
  );
const board = (over) => <DialBoard dial={dial()} label="Commission Pool" note="1%" empty="Type a contract value." {...over} />;
const chip = (name) => within(screen.getByRole("group", { name: "Look into" })).getByRole("button", { name });

describe.each([["not measured", 0], ["phone", 360], ["tablet", 800], ["desktop", 1100]])("the board (%s)", (_, width) => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback) { this.callback = callback; }
      observe() { this.callback([{ contentRect: { width } }]); }
      disconnect() {}
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lists every department, and only the opened one after a press", () => {
    render(board());
    expect(screen.getByRole("region", { name: "Sales" })).toHaveTextContent("Deal Owner₱4,107.1");
    expect(screen.queryAllByRole("img")).toHaveLength(width ? 1 : 0);
    fireEvent.click(chip("Operations"));
    expect(screen.queryByText("Deal Owner")).not.toBeInTheDocument();
    expect(screen.getAllByText("Operations Manager")[0]).toBeInTheDocument();
    expect(chip("Operations")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(chip("Whole pool"));
    expect(screen.getByRole("region", { name: "Sales" })).toBeInTheDocument();
  });

  it("reads out the part that is pointed at", () => {
    render(board());
    fireEvent.focus(within(screen.getByRole("region", { name: "Sales" })).getByRole("listitem"));
    expect(screen.getByText(/Agent One gets/)).toHaveTextContent(/as Deal Owner, which is 50% of the pool/);
  });
});

it("asks for an amount when there is none yet", () => {
  render(board({ dial: dial(0) }));
  expect(screen.getByText("Type a contract value.")).toBeInTheDocument();
});

it("shows no peso to a viewer who sees percentages only", () => {
  const { container } = render(
    <DialBoard label="Commission Pool" note="" dial={poolDial({ totals: [{ name: "Sales", isSales: true, allocationPercent: 50 }, { name: "Operations", allocationPercent: 50 }], ledger: [], setUp: [], fullView: false })} />,
  );
  expect(container).not.toHaveTextContent("₱");
});
