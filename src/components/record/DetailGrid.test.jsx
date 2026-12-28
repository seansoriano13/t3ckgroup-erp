import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import DetailGrid from "./DetailGrid";

describe("DetailGrid", () => {
  it("puts an uppercase label above each value", () => {
    render(<DetailGrid items={[{ label: "PO", value: "PO-1", mono: true }, { label: "Serial numbers", value: "A1" }]} />);

    const label = screen.getByText("PO");
    expect(label.tagName).toBe("DT");
    expect(label).toHaveClass("uppercase");
    expect(label.nextElementSibling).toHaveTextContent("PO-1");
    expect(label.nextElementSibling).toHaveClass("font-mono");
    expect(screen.getByText("A1")).not.toHaveClass("font-mono");
  });

  it("explains a field on hover or focus of its label", async () => {
    render(<DetailGrid items={[{ label: "PO date", value: "Dec 5, 2026", help: "The day of the client's PO." }]} />);
    await userEvent.tab();
    expect(screen.getByText("PO date")).toHaveFocus();
    expect(await screen.findByText("The day of the client's PO.")).toBeInTheDocument();
  });

  it("reads a missing value as a dash, or leaves the field out with hideEmpty", () => {
    const items = [{ label: "SOR", value: null }, { label: "Boxes", value: 2 }];
    const { rerender } = render(<DetailGrid items={items} />);
    expect(screen.getByText("SOR").nextElementSibling).toHaveTextContent("—");

    rerender(<DetailGrid hideEmpty items={items} />);
    expect(screen.queryByText("SOR")).not.toBeInTheDocument();
    expect(screen.getByText("Boxes")).toBeInTheDocument();
  });

  it("keeps a zero as a value", () => {
    render(<DetailGrid hideEmpty items={[{ label: "Boxes", value: 0 }]} />);
    expect(screen.getByText("Boxes").nextElementSibling).toHaveTextContent("0");
  });
});
