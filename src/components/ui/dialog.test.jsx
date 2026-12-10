import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { setupUser } from "@/test/support";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { RecordModalContent } from "./record-modal";
import { SelectField } from "./SelectField";
import { LAYERS } from "@/lib/layers";

// The layer an element sits on: its name from the stacking ladder (ADR 0058).
const layerNameOf = (element) => {
  for (let el = element; el; el = el.parentElement) {
    const classes = (el.getAttribute("class") ?? "").split(/\s+/);
    const names = classes.map((c) => c.match(/^!?z-([a-z-]+)$/)?.[1]).filter((name) => LAYERS.includes(name));
    if (names.length) return names.at(-1);
  }
  return undefined;
};
// Its height on the ladder, for comparing two layers.
const layerOf = (element) => LAYERS.indexOf(layerNameOf(element));
const popup = () => document.querySelector("[data-slot='dialog-content']");
const backdrop = () => document.querySelector("[data-slot='dialog-overlay']");

// #929: "Pick existing file" and "Revert to last stage" opened under the SOR window.
describe("Dialog layers", () => {
  it("puts a dialog with no layer of its own above the record windows", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Pick existing file</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(layerNameOf(popup())).toBe("dialog");
    expect(layerNameOf(backdrop())).toBe("dialog");
    expect(layerOf(popup())).toBeGreaterThan(LAYERS.indexOf("record-drawer"));
  });

  it("keeps a record window on its own layer, under the dialogs opened from it", () => {
    render(
      <Dialog open>
        <RecordModalContent layer="record">
          <DialogTitle>SOR</DialogTitle>
        </RecordModalContent>
      </Dialog>,
    );
    expect(layerNameOf(popup())).toBe("record");
    expect(layerNameOf(backdrop())).toBe("record");
    expect(layerOf(popup())).toBeLessThan(LAYERS.indexOf("dialog"));
  });

  it("keeps a dialog on its layer with one backdrop", () => {
    render(
      <Dialog open>
        <DialogContent layer="dialog-over" className="sm:max-w-md">
          <DialogTitle>Confirm</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(layerNameOf(popup())).toBe("dialog-over");
    expect(document.querySelectorAll("[data-slot='dialog-overlay']")).toHaveLength(1);
  });

  // Hotfix: the Broadcast window wrote `z-70`. Its backdrop stayed at 80, on top of it,
  // and blurred the whole window.
  it("never puts the backdrop above its own dialog", () => {
    render(
      <Dialog open>
        <DialogContent className="z-70">
          <DialogTitle>Broadcast</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(layerNameOf(backdrop())).toBe(layerNameOf(popup()));
    expect(popup().className.split(/\s+/)).not.toContain("z-70");
  });

  it("refuses a layer that is not on the ladder", () => {
    expect(() =>
      render(
        <Dialog open>
          <DialogContent layer="z-[70]">
            <DialogTitle>Typo</DialogTitle>
          </DialogContent>
        </Dialog>,
      ),
    ).toThrow(/Unknown layer/);
  });

  it("opens a select's list above the dialog it sits in", async () => {
    const user = setupUser();
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Revert to last stage</DialogTitle>
          <SelectField options={[{ value: "a", label: "Alpha" }]} placeholder="Pick" />
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByRole("combobox"));
    const option = await screen.findByRole("option", { name: "Alpha" });
    expect(layerOf(option)).toBeGreaterThan(layerOf(popup()));
  });
});

// #957: a tall dialog must never run off the screen with its buttons out of reach.
describe("Dialog height", () => {
  it("limits a dialog to the screen minus a 16px inset and lets it scroll", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Tall form</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const { className } = popup();
    expect(className).toContain("max-h-[calc(100vh-2rem)]");
    expect(className).toContain("supports-[height:1dvh]:max-h-[calc(100dvh-2rem)]");
    expect(className).toContain("overflow-y-auto");
  });

  it("caps its height to the screen and scrolls its body (#980)", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>File Time Off</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(popup().className).toContain("supports-[height:1dvh]:max-h-[calc(100dvh-2rem)]");
    expect(popup().className).toContain("overflow-y-auto");
  });

  it("opens as a full-height sheet below 640px unless it opts out (#980)", () => {
    const { unmount } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Sheet</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(popup().className).toContain("max-md:!h-auto");
    expect(popup().className).toContain("max-md:rounded-t-2xl");
    unmount();
    render(
      <Dialog open>
        <DialogContent sheet={false}>
          <DialogTitle>Small</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(popup().className).not.toContain("max-md:!h-auto");
  });

  it("lets a caller keep its own overflow for a pinned header and footer", () => {
    render(
      <Dialog open>
        <DialogContent className="flex flex-col overflow-hidden">
          <DialogTitle>Pinned</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(popup().className).toContain("overflow-hidden");
    expect(popup().className).not.toContain("overflow-y-auto");
  });
});

// iPhone Safari: a phone window sized with 100dvh ran past the bottom of the
// screen and hid the chat message box. Every phone window pins top and bottom
// instead, so it can never be taller than what is on screen.
describe("phone windows fit the iPhone screen", () => {
  const phoneClasses = (element) => element.className.split(/\s+/).filter((c) => c.startsWith("max-md:"));
  it.each([
    ["a dialog sheet", () => <DialogContent><DialogTitle>Chat</DialogTitle></DialogContent>],
    ["a record window", () => <RecordModalContent><DialogTitle>SOR</DialogTitle></RecordModalContent>],
  ])("%s is pinned to the top and bottom, never sized with dvh", (_, content) => {
    render(<Dialog open>{content()}</Dialog>);
    const phone = phoneClasses(popup());
    expect(phone).toEqual(expect.arrayContaining(["max-md:!top-0", "max-md:!bottom-0", "max-md:!h-auto"]));
    expect(phone.filter((c) => /h-dvh|dvh\)?\]?$/.test(c) && !c.includes("max-h-none"))).toEqual([]);
  });
});
