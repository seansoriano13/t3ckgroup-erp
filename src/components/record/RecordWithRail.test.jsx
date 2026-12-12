import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

let phone = true;
let laptop = false;
vi.mock("@/hooks/useScreenBand", () => ({ useIsPhone: () => phone, useRoomy: () => !phone, LAPTOP_UP_QUERY: "laptop-up" }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: (query) => query === "laptop-up" && laptop }));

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

  it("narrow inline: under the wide breakpoint the card sits above the body as a block, with no button or bar", () => {
    phone = true;
    render(
      <RecordWithRail status="Grade" rail={<p>Card</p>} narrow="inline">
        <p>Body</p>
      </RecordWithRail>,
    );
    expect(screen.getByText("Card")).toBeInTheDocument();
    expect(screen.queryByText(/Your move/)).not.toBeInTheDocument();
  });

  it("from 1024px shows the card on the page, with no Your move button", () => {
    phone = false;
    laptop = true;
    render(
      <RecordWithRail status="Sign Check by" rail={<p>Card</p>}>
        <p>Body</p>
      </RecordWithRail>,
    );
    laptop = false;
    expect(screen.getByText("Card")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Your move/ })).not.toBeInTheDocument();
  });

  it("with no rail draws only the body", () => {
    phone = false;
    render(
      <RecordWithRail rail={null} narrow="inline">
        <p>Body</p>
      </RecordWithRail>,
    );
    expect(screen.getByText("Body")).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });
});
