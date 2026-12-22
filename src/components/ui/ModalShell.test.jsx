import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import ModalShell from "./ModalShell";

function shell(props) {
  return (
    <ModalShell open onOpenChange={() => {}} crumbs={["Transmittal", "TG03_0007"]} {...props}>
      <p>body</p>
    </ModalShell>
  );
}

describe("ModalShell record size", () => {
  it("has no footer bar and no Expand, even when asked, and keeps the X", () => {
    render(shell({ size: "record", expandable: true, actions: <button type="button">Save</button> }));

    expect(screen.getByRole("dialog")).toHaveAttribute("data-modal-shell", "record");
    expect(screen.getByText("body")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Expand" })).not.toBeInTheDocument();
    expect(screen.queryByText("to cancel")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close window" })).toBeInTheDocument();
  });

  it("fills the screen on a phone and is the RecordModal size elsewhere", () => {
    render(shell({ size: "record" }));
    const dialog = screen.getByRole("dialog");

    expect(dialog.className).toContain("max-w-[1400px]");
    expect(dialog.className).toContain("max-md:!w-screen");
  });

  it("renders compact and wide as full-height sheets on a phone (#980)", () => {
    for (const size of ["compact", "wide"]) {
      const { unmount } = render(shell({ size }));
      const dialog = screen.getByRole("dialog");
      expect(dialog.className).toContain("max-md:!h-auto");
      expect(dialog.className).toContain("max-md:rounded-t-2xl");
      unmount();
    }
  });

  it("still gives the other sizes their footer and Expand", () => {
    render(shell({ size: "wide", expandable: true }));

    expect(screen.getByRole("button", { name: "Expand" })).toBeInTheDocument();
    expect(screen.getByText("to cancel")).toBeInTheDocument();
  });
});

describe("ModalShell first focus (#1353)", () => {
  it("starts on the window, not a header button, and Tab reaches the header", async () => {
    const user = userEvent.setup();
    render(shell({ size: "record", headerActions: <button type="button">More</button> }));

    await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
    await user.tab();
    expect(screen.getByRole("button", { name: "More" })).toHaveFocus();
  });

  it("closes on Escape straight after opening", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(shell({ onOpenChange }));

    await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(onOpenChange.mock.calls[0][0]).toBe(false);
  });

  it("leaves focus on an autoFocus field", async () => {
    render(
      <ModalShell open onOpenChange={() => {}}>
        <input aria-label="PO number" autoFocus />
      </ModalShell>,
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText("PO number")).toHaveFocus();
  });
});

describe("ModalShell exitFirst", () => {
  it("shuts the window first, then tells the caller", async () => {
    const onOpenChange = vi.fn();
    render(shell({ exitFirst: true, onOpenChange }));

    await userEvent.click(screen.getByRole("button", { name: "Close window" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    // `open` never changed, so it was the shell itself that shut the window.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("ModalShell badge", () => {
  const badge = () => document.querySelector("[data-modal-shell-badge]");

  it("shows the Purchasing P by default", () => {
    render(shell());
    expect(badge()).toHaveTextContent(/^P$/);
  });

  it("shows the badge the caller gives instead", () => {
    render(shell({ badge: <svg data-testid="own-badge" /> }));
    expect(badge()).toContainElement(screen.getByTestId("own-badge"));
    expect(badge()).toHaveTextContent("");
  });

  it("casts a neutral shadow, not an indigo one", () => {
    render(shell());
    expect(screen.getByRole("dialog").className).toContain("rgba(0,0,0,0.15)");
    expect(screen.getByRole("dialog").className).not.toContain("79,70,229");
  });
});
