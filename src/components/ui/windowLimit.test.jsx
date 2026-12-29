import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import ConfirmDialog from "./ConfirmDialog";
import ModalShell from "./ModalShell";
import { Drawer, DrawerContent, DrawerTitle } from "./drawer";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Input } from "./input";
import { Button } from "./button";
import { takeWindowViolations } from "@/lib/windows";

function Form({ title, windowKind, children }) {
  return (
    <Dialog open>
      <DialogContent windowKind={windowKind}>
        <DialogTitle>{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** A form with a next step, each opened by a button. */
function FormWithStep() {
  const [open, setOpen] = useState(true);
  const [next, setNext] = useState(false);
  return (
    <ModalShell open={open} onOpenChange={setOpen} title="New memo">
      <Input aria-label="Subject" />
      <Button type="button" onClick={() => setNext(true)}>Crop</Button>
      {next && (
        <ModalShell open onOpenChange={setNext} step="the memo" title="Edit picture">
          <p>The picture</p>
        </ModalShell>
      )}
    </ModalShell>
  );
}

/** A side panel with a note box and a button that opens a form elsewhere on the page. */
function PanelAndForm() {
  const [form, setForm] = useState(false);
  return (
    <>
      <Drawer open>
        <DrawerContent>
          <DrawerTitle>Your move</DrawerTitle>
          <Input aria-label="Note" />
          <Button type="button" onClick={() => setForm(true)}>Send back</Button>
        </DrawerContent>
      </Drawer>
      <ModalShell open={form} onOpenChange={setForm} title="Send it back">
        <p>Why?</p>
      </ModalShell>
    </>
  );
}

describe("the shared windows keep the limit (ADR 0068)", () => {
  it("warns when one window too many opens, and still opens it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <>
        <Form title="First" />
        <Form title="Second" />
      </>,
    );
    expect(await screen.findByText("Second")).toBeInTheDocument();
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("2 forms or side panels")));
    // This test means to break the limit, so it takes the break back off the shared check.
    expect(takeWindowViolations()).not.toHaveLength(0);
  });

  it("does not count a picture viewer, or a window that is closing", async () => {
    const view = render(<Form title="First" />);
    view.rerender(
      <>
        <Form title="First" />
        <Form title="Picture" windowKind={null} />
        <ConfirmDialog open onOpenChange={() => {}} title="Sure?" />
      </>,
    );
    view.rerender(
      <>
        <Dialog open={false}>
          <DialogContent>
            <DialogTitle>First</DialogTitle>
          </DialogContent>
        </Dialog>
        <Form title="Next" />
      </>,
    );
    await screen.findByText("Next");
    expect(takeWindowViolations()).toEqual([]);
  });

  it("swaps a form for its step, and Esc goes back one step with what was typed", async () => {
    const user = userEvent.setup();
    render(<FormWithStep />);
    await user.type(screen.getByLabelText("Subject"), "Fire drill");
    await user.click(screen.getByRole("button", { name: "Crop" }));

    expect(await screen.findByRole("button", { name: "Back to the memo" })).toBeInTheDocument();
    const form = document.querySelector("[data-modal-shell]");
    expect(form).toHaveClass("!invisible");
    const step = [...document.querySelectorAll("[data-modal-shell]")].at(-1);
    await waitFor(() => expect(step).toContainElement(document.activeElement));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("The picture")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Subject")).toHaveValue("Fire drill");
    expect(form).not.toHaveClass("!invisible");
  });

  it("puts a side panel out of sight under a form, keeping what was typed in it", async () => {
    const user = userEvent.setup();
    render(<PanelAndForm />);
    await user.type(screen.getByLabelText("Note"), "Check the total");
    await user.click(screen.getByRole("button", { name: "Send back" }));

    expect(await screen.findByText("Why?")).toBeInTheDocument();
    // The form listens for Esc once it has taken focus, a moment after it is drawn.
    const formWindow = document.querySelector("[data-modal-shell]");
    await waitFor(() => expect(formWindow).toContainElement(document.activeElement));
    const panel = document.querySelector('[data-slot="drawer-content"]');
    expect(panel).toHaveClass("!invisible");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Why?")).not.toBeInTheDocument());
    await waitFor(() => expect(panel).not.toHaveClass("!invisible"));
    expect(screen.getByLabelText("Note")).toHaveValue("Check the total");
  });
});
