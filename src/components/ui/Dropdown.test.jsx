import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { setupUser } from "@/test/support";
import Dropdown from "./Dropdown";

describe("Dropdown", () => {
  it("opens on trigger click and closes when clicking outside", async () => {
    const user = setupUser();
    render(
      <div>
        <div data-testid="outside">Outside area</div>
        <Dropdown trigger={<button>Open Menu</button>}>
          {({ close }) => (
            <div>
              <p>Menu Content</p>
              <button onClick={close}>Done</button>
            </div>
          )}
        </Dropdown>
      </div>
    );

    expect(screen.queryByText("Menu Content")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Menu" }));
    expect(screen.getByText("Menu Content")).toBeInTheDocument();

    // Clicking outside closes the dropdown
    await user.click(screen.getByTestId("outside"));
    expect(screen.queryByText("Menu Content")).not.toBeInTheDocument();
  });

  it("closes when pressing Escape", async () => {
    const user = setupUser();
    render(
      <Dropdown trigger={<button>Open Menu</button>}>
        <div>Menu Content</div>
      </Dropdown>
    );

    await user.click(screen.getByRole("button", { name: "Open Menu" }));
    expect(screen.getByText("Menu Content")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByText("Menu Content")).not.toBeInTheDocument();
  });

  // Both popovers portal to document.body, so the inner one is a sibling of
  // the outer, not a descendant: the outer used to close on mousedown and
  // unmount the inner before its click could fire. That is the Flow Canvas
  // "View as" / "Access settings" bug — a PeoplePicker inside a portalled
  // Dropdown, where no option could be picked.
  describe("nested inside a portalled Dropdown", () => {
    const NestedFixture = ({ onPick }) => (
      <div>
        <div data-testid="outside">Outside area</div>
        <Dropdown usePortal trigger={<button>View as</button>}>
          {() => (
            <div>
              <p>Outer Panel</p>
              <Dropdown usePortal trigger={<button>Add people</button>}>
                {({ close }) => (
                  <button
                    onClick={() => {
                      onPick();
                      close();
                    }}
                  >
                    Ana Reyes
                  </button>
                )}
              </Dropdown>
            </div>
          )}
        </Dropdown>
      </div>
    );

    it("picks an inner option without closing the outer popover", async () => {
      const user = setupUser();
      const onPick = vi.fn();
      render(<NestedFixture onPick={onPick} />);

      await user.click(screen.getByRole("button", { name: "View as" }));
      await user.click(screen.getByRole("button", { name: "Add people" }));
      await user.click(screen.getByRole("button", { name: "Ana Reyes" }));

      expect(onPick).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Outer Panel")).toBeInTheDocument();
    });

    it("gives Escape to the innermost popover only", async () => {
      const user = setupUser();
      render(<NestedFixture onPick={() => {}} />);

      await user.click(screen.getByRole("button", { name: "View as" }));
      await user.click(screen.getByRole("button", { name: "Add people" }));

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("button", { name: "Ana Reyes" })).not.toBeInTheDocument();
      expect(screen.getByText("Outer Panel")).toBeInTheDocument();

      await user.keyboard("{Escape}");
      expect(screen.queryByText("Outer Panel")).not.toBeInTheDocument();
    });

    it("still closes the outer popover on a genuine outside click", async () => {
      const user = setupUser();
      render(<NestedFixture onPick={() => {}} />);

      await user.click(screen.getByRole("button", { name: "View as" }));
      await user.click(screen.getByRole("button", { name: "Add people" }));

      await user.click(screen.getByTestId("outside"));
      expect(screen.queryByText("Outer Panel")).not.toBeInTheDocument();
    });
  });

  describe("keeping a portal popover on screen", () => {
    const POPOVER_WIDTH = 200;
    let restore;
    afterEach(() => restore?.());

    // jsdom has no layout. `place(rect)` lets a test decide where the popover
    // measures, given the positioning transform on its wrapper.
    function stubLayout(placePopover) {
      const original = HTMLElement.prototype.getBoundingClientRect;
      HTMLElement.prototype.getBoundingClientRect = function () {
        if (this.style.position === "relative") return placePopover(this);
        return { left: 40, right: 100, top: 10, bottom: 40, width: 60, height: 30, x: 40, y: 10 };
      };
      restore = () => {
        HTMLElement.prototype.getBoundingClientRect = original;
      };
    }

    const fixture = () => (
      <Dropdown usePortal placement="bottom-end" trigger={<button>Plus</button>}>
        <div>Menu</div>
      </Dropdown>
    );

    it("nudges a popover that hangs off the left edge back inside it", async () => {
      const user = setupUser();
      // Honest layout: a right-aligned popover's right edge is the x of its wrapper's translate.
      stubLayout((el) => {
        const right = parseFloat(/calc\((-?[\d.]+)px/.exec(el.parentElement.style.transform)[1]);
        return { left: right - POPOVER_WIDTH, right, top: 50, bottom: 90, width: POPOVER_WIDTH, height: 40 };
      });
      render(fixture());
      await user.click(screen.getByRole("button", { name: "Plus" }));

      const wrapper = screen.getByText("Menu").parentElement.parentElement;
      const left = parseFloat(/calc\((-?[\d.]+)px/.exec(wrapper.style.transform)[1]) - POPOVER_WIDTH;
      expect(left).toBeGreaterThanOrEqual(12);
    });

    it("does not loop when the popover never moves with the nudge (#185 on a phone)", async () => {
      const user = setupUser();
      // The browser lays the popover out somewhere the style cannot move it
      // (width tied to the nudge, a different viewport): left stays off-screen.
      stubLayout(() => ({ left: 0, right: POPOVER_WIDTH, top: 50, bottom: 90, width: POPOVER_WIDTH, height: 40 }));
      const errors = [];
      const onError = (e) => {
        e.preventDefault();
        errors.push(e.message ?? String(e.error));
      };
      window.addEventListener("error", onError);
      vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        render(fixture());
        await user.click(screen.getByRole("button", { name: "Plus" }));
      } finally {
        window.removeEventListener("error", onError);
      }
      expect(errors).toEqual([]);
      expect(screen.getByText("Menu")).toBeInTheDocument();
    });

    it("enters upward when it flips above a trigger near the bottom of the window", async () => {
      const user = setupUser();
      const original = HTMLElement.prototype.getBoundingClientRect;
      const low = window.innerHeight - 40;
      HTMLElement.prototype.getBoundingClientRect = () => ({
        left: 40, right: 100, top: low, bottom: low + 30, width: 60, height: 30, x: 40, y: low,
      });
      restore = () => {
        HTMLElement.prototype.getBoundingClientRect = original;
      };
      render(
        <Dropdown usePortal trigger={<button>Plus</button>}>
          <div>Menu</div>
        </Dropdown>,
      );
      await user.click(screen.getByRole("button", { name: "Plus" }));
      expect(screen.getByText("Menu").parentElement).toHaveClass("popover-enter-up");
    });

    it("keeps the downward entrance when there is room below", async () => {
      const user = setupUser();
      render(
        <Dropdown usePortal trigger={<button>Plus</button>}>
          <div>Menu</div>
        </Dropdown>,
      );
      await user.click(screen.getByRole("button", { name: "Plus" }));
      expect(screen.getByText("Menu").parentElement).not.toHaveClass("popover-enter-up");
    });
  });
});

