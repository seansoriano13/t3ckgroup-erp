import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { printIntoWindow, waitForImages } from "./htmlPrinter";

const fakeImage = (complete) => {
  const handlers = {};
  return {
    complete,
    addEventListener: (name, fn) => {
      handlers[name] = fn;
    },
    fire: (name) => handlers[name]?.(),
  };
};
const fakeWindow = (images) => ({
  document: { open: vi.fn(), write: vi.fn(), close: vi.fn(), images },
  print: vi.fn(),
});

describe("printIntoWindow waits for every picture", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("prints straight after the font pause when there is no picture still loading", async () => {
    const win = fakeWindow([fakeImage(true)]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(750);
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("holds the print until a loading picture has loaded", async () => {
    const img = fakeImage(false);
    const win = fakeWindow([img]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(5000);
    expect(win.print).not.toHaveBeenCalled();
    img.fire("load");
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("a picture that fails does not block the print", async () => {
    const img = fakeImage(false);
    const win = fakeWindow([img]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(800);
    img.fire("error");
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("gives up after the cap so a stuck picture can't hang the print", async () => {
    const win = fakeWindow([fakeImage(false)]);
    const done = printIntoWindow(win, "<p>x</p>");
    await vi.advanceTimersByTimeAsync(750 + 15000);
    await done;
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it("waitForImages resolves at once with no document images", async () => {
    await expect(waitForImages({ images: [] })).resolves.toBeUndefined();
  });
});
