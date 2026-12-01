import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { NeededTag } from "./FormFields";

// #1381: the Needed tag is readable (11px label size), not 9px.
describe("NeededTag", () => {
  it("uses the 11px label size", () => {
    render(<NeededTag />);
    const tag = screen.getByText("Needed");
    expect(tag).toHaveClass("text-label");
    expect(tag.className).not.toContain("text-[9px]");
  });
});
