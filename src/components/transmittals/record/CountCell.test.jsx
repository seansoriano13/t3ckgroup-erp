import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import CountCell from "./CountCell";

const hidden = { id: "l1", position: 1, unit: "Unit", quantity: null, quantityHidden: true, counts: [] };

function Harness({ line, onSave }) {
  const [value, setValue] = useState("");
  return <CountCell line={line} value={value} onChange={setValue} onSave={() => onSave(value)} />;
}

describe("CountCell", () => {
  it("asks for a count in place of the number, on a numeric keyboard", async () => {
    const onSave = vi.fn();
    render(<Harness line={hidden} onSave={onSave} />);
    expect(screen.getByText("Type your count to see it")).toBeInTheDocument();
    const box = screen.getByRole("textbox", { name: "Your count, line 1" });
    expect(box).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByRole("button", { name: "Save count" })).toBeDisabled();
    await userEvent.type(box, "5");
    await userEvent.click(screen.getByRole("button", { name: "Save count" }));
    expect(onSave).toHaveBeenCalledWith("5");
  });

  it("takes decimals for a measured unit", () => {
    render(<Harness line={{ ...hidden, unit: "m" }} onSave={vi.fn()} />);
    expect(screen.getByRole("textbox")).toHaveAttribute("inputmode", "decimal");
  });

  it("asks for one more count after a different one, without saying which way", () => {
    render(<Harness line={{ ...hidden, counts: [{ attempt: 1, counted: 5, final: false }] }} onSave={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Your count is different. Please count again.");
    expect(screen.queryByText(/short|over|Expected/)).not.toBeInTheDocument();
  });

  it("shows both counts and the difference once final", () => {
    const line = {
      ...hidden,
      quantityHidden: false,
      quantity: 6,
      quantityReceived: 5,
      counts: [
        { attempt: 1, counted: 4, final: false },
        { attempt: 2, counted: 5, final: true },
      ],
    };
    render(<Harness line={line} onSave={vi.fn()} />);
    expect(screen.getByText("First count 4, second count 5. Expected 6: 1 short.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("shows nothing for a line nobody counted", () => {
    const { container } = render(<Harness line={{ ...hidden, quantityHidden: false, quantity: 6 }} onSave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
