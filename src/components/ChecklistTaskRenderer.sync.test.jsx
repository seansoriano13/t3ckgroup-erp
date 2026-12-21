import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import ChecklistTaskRenderer from "./ChecklistTaskRenderer";

/**
 * Phased checklist ticks must never undo each other (reported 2026-12-21:
 * ticking one item unticked another, ticking that one unticked the last, and
 * one click sometimes ticked two items).
 */

const phases = () => [
  {
    id: "g-1",
    title: "Phase 1",
    items: [
      { id: "i-1", text: "Measure the room", checked: false },
      { id: "i-2", text: "Order the cable", checked: false },
      { id: "i-3", text: "Label the ports", checked: false },
    ],
  },
  {
    id: "g-2",
    title: "Phase 2",
    items: [{ id: "i-4", text: "Run the cable", checked: false }],
  },
];

/** A save the test finishes by hand, to stand in for a slow network. */
function deferredSaves() {
  const calls = [];
  const save = vi.fn(
    (value) =>
      new Promise((resolve, reject) => calls.push({ value, resolve, reject })),
  );
  return { save, calls };
}

const tickOf = (text) =>
  screen.getByText(text).closest("div").querySelector("button");
const isTicked = (text) =>
  screen.getByText(text).closest("span").className.includes("line-through");
const checkedTexts = (json) =>
  JSON.parse(json)
    .flatMap((g) => g.items)
    .filter((i) => i.checked)
    .map((i) => i.text);

describe("ChecklistTaskRenderer ticks do not undo each other", () => {
  it("keeps the first tick when a refetch brings back the old list mid-save", async () => {
    const { save, calls } = deferredSaves();
    const { rerender } = render(
      <ChecklistTaskRenderer description={phases()} isOwner onInlineCheck={save} syncKey="task:t1" />,
    );

    fireEvent.click(tickOf("Measure the room"));
    expect(isTicked("Measure the room")).toBe(true);

    // A refetch (realtime, window focus, a form refill) hands back the list
    // as it was before the tick: a new object with the old content.
    rerender(
      <ChecklistTaskRenderer description={phases()} isOwner onInlineCheck={save} syncKey="task:t1" />,
    );
    expect(isTicked("Measure the room")).toBe(true);

    fireEvent.click(tickOf("Order the cable"));
    await act(async () => calls[0].resolve());

    // The last save carries both ticks.
    const last = save.mock.calls.at(-1)[0];
    expect(checkedTexts(last)).toEqual(["Measure the room", "Order the cable"]);
    expect(isTicked("Measure the room")).toBe(true);
    expect(isTicked("Order the cable")).toBe(true);
  });

  it("sends one save at a time, newest list last, so an old save cannot land after a new one", async () => {
    const { save, calls } = deferredSaves();
    render(<ChecklistTaskRenderer description={phases()} isOwner onInlineCheck={save} syncKey="task:t2" />);

    fireEvent.click(tickOf("Measure the room"));
    fireEvent.click(tickOf("Order the cable"));
    fireEvent.click(tickOf("Label the ports"));

    // Only the first save has gone out; the rest wait for it.
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => calls[0].resolve());

    // The two waiting ticks go out together as one newest list.
    expect(save).toHaveBeenCalledTimes(2);
    expect(checkedTexts(calls[1].value)).toEqual([
      "Measure the room",
      "Order the cable",
      "Label the ports",
    ]);
    await act(async () => calls[1].resolve());
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("ignores the server's older copies after the save, then follows a real new value", async () => {
    const { save, calls } = deferredSaves();
    const el = (description) => (
      <ChecklistTaskRenderer description={description} isOwner onInlineCheck={save} syncKey="task:t3" />
    );
    const { rerender } = render(el(phases()));

    fireEvent.click(tickOf("Measure the room"));
    await act(async () => calls[0].resolve());

    // A cache that has not refetched yet still echoes the old list.
    rerender(el(phases()));
    expect(isTicked("Measure the room")).toBe(true);

    // Someone edits the list elsewhere: that new list is shown.
    const edited = phases();
    edited[0].items[2] = { id: "i-3", text: "Label the ports", checked: true };
    rerender(el(edited));
    expect(isTicked("Label the ports")).toBe(true);
    expect(isTicked("Measure the room")).toBe(false);
  });

  it("puts the server's copy back when the last save fails", async () => {
    const { save, calls } = deferredSaves();
    render(<ChecklistTaskRenderer description={phases()} isOwner onInlineCheck={save} syncKey="task:t4" />);

    fireEvent.click(tickOf("Measure the room"));
    expect(isTicked("Measure the room")).toBe(true);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => calls[0].reject(new Error("offline")));
    err.mockRestore();
    expect(isTicked("Measure the room")).toBe(false);
  });

  it("ticks only the clicked item when a saved list repeats an id", () => {
    // Lists saved before this fix could repeat ids: the editor restarted its
    // id counter on every page load.
    const repeated = [
      {
        id: "group-1",
        title: "Phase 1",
        items: [
          { id: "item-2", text: "Measure the room", checked: false },
          { id: "item-2", text: "Order the cable", checked: false },
        ],
      },
      { id: "group-1", title: "Phase 2", items: [{ id: "item-2", text: "Run the cable", checked: false }] },
    ];
    const save = vi.fn();
    render(<ChecklistTaskRenderer description={repeated} isOwner onInlineCheck={save} syncKey="task:t5" />);

    fireEvent.click(tickOf("Order the cable"));

    expect(checkedTexts(save.mock.calls[0][0])).toEqual(["Order the cable"]);
    expect(isTicked("Order the cable")).toBe(true);
    expect(isTicked("Measure the room")).toBe(false);
  });
});
