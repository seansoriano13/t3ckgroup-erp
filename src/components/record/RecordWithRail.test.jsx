import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

let phone = true;
vi.mock("@/hooks/useScreenBand", () => ({ useIsPhone: () => phone, useRoomy: () => !phone }));

import RecordWithRail from "./RecordWithRail";

const page = (editing) => (
  <RecordWithRail status="Sign Check by" rail={<p>Card</p>} editing={editing}>
    <button type="button">Save all</button>
  </RecordWithRail>
);

describe("RecordWithRail (#1376)", () => {
  it("leaves out the phone Your move bar while a section is in edit mode, and brings it back after", () => {
    phone = true;
    const { rerender } = render(page(false));
    expect(screen.getByText(/Your move · Sign Check by/)).toBeInTheDocument();
    rerender(page(true));
    expect(screen.queryByText(/Your move/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save all" })).toBeInTheDocument();
    rerender(page(false));
    expect(screen.getByText(/Your move · Sign Check by/)).toBeInTheDocument();
  });

  it("keeps the rail on wider screens while editing", () => {
    phone = false;
    render(page(true));
    expect(screen.getByText("Card")).toBeInTheDocument();
  });
});
