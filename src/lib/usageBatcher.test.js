import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createUsageBatcher, cleanPageName, WINDOW_MS, HIDE_GAP_MS, MAX_PAGES_PER_BATCH } from "./usageBatcher";

describe("usage batcher", () => {
  let send;
  let batcher;

  beforeEach(() => {
    vi.useFakeTimers();
    send = vi.fn(() => Promise.resolve());
    batcher = createUsageBatcher({ send });
  });
  afterEach(() => {
    batcher.stop();
    vi.useRealTimers();
  });

  it("counts visits in memory and sends nothing until the window ends", () => {
    batcher.visit("IPAS");
    batcher.visit("IPAS");
    batcher.visit("My Tasks");
    vi.advanceTimersByTime(WINDOW_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual([
      { page: "IPAS", visits: 2 },
      { page: "My Tasks", visits: 1 },
    ]);
  });

  it("sends once per window however many pages are opened", async () => {
    for (let i = 0; i < 50; i++) batcher.visit(i % 2 ? "IPAS" : "Calendar");
    vi.advanceTimersByTime(WINDOW_MS);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 50; i++) batcher.visit("IPAS");
    vi.advanceTimersByTime(WINDOW_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends what it holds when the tab is hidden, with keepalive", () => {
    batcher.visit("Calendar");
    expect(batcher.hidden()).toBe(true);
    expect(send).toHaveBeenCalledWith([{ page: "Calendar", visits: 1 }], { keepalive: true });
  });

  it("sends nothing on hide when nothing is held", () => {
    expect(batcher.hidden()).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not burst when the tab is hidden and shown again and again", async () => {
    batcher.visit("Calendar");
    batcher.hidden();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i++) {
      batcher.visit("IPAS");
      batcher.hidden();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(send).toHaveBeenCalledTimes(1);
    // After the gap the next hide may send what waited.
    await vi.advanceTimersByTimeAsync(HIDE_GAP_MS);
    batcher.hidden();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toEqual([{ page: "IPAS", visits: 10 }]);
  });

  it("drops a failed batch and does not retry it", async () => {
    send.mockRejectedValueOnce(new Error("offline"));
    batcher.visit("IPAS");
    vi.advanceTimersByTime(WINDOW_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(batcher.pendingPages()).toBe(0);
    await vi.advanceTimersByTimeAsync(WINDOW_MS * 5);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("holds at most one send in flight", () => {
    send.mockReturnValue(new Promise(() => {}));
    batcher.visit("IPAS");
    batcher.hidden();
    batcher.visit("Calendar");
    expect(batcher.hidden()).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends what it holds when the page closes, even inside the gap (#1667)", async () => {
    batcher.visit("Calendar");
    batcher.hidden();
    await vi.advanceTimersByTimeAsync(1000);
    batcher.visit("IPAS");
    expect(batcher.hidden()).toBe(false);
    expect(batcher.closing()).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith([{ page: "IPAS", visits: 1 }], { keepalive: true });
  });

  it("sends on close even with a send in flight, and nothing when nothing is held (#1667)", () => {
    send.mockReturnValue(new Promise(() => {}));
    batcher.visit("IPAS");
    batcher.hidden();
    batcher.visit("Calendar");
    expect(batcher.closing()).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(batcher.closing()).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never sends more pages than a batch holds", () => {
    for (let i = 0; i < MAX_PAGES_PER_BATCH + 5; i++) batcher.visit(`Page ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
    batcher.hidden();
    expect(send.mock.calls[0][0].length).toBe(MAX_PAGES_PER_BATCH);
    expect(batcher.pendingPages()).toBe(5);
  });

  it("never holds or sends an address or a record number", () => {
    batcher.visit("/purchasing/ipas/3f2a");
    batcher.visit("IPAS?search=acme");
    batcher.visit("IPAS S07696");
    batcher.visit("#/tasks");
    batcher.visit("x".repeat(61));
    batcher.visit(null);
    batcher.visit("");
    expect(batcher.pendingPages()).toBe(0);
    batcher.visit("IPAS Sign-offs");
    batcher.hidden();
    expect(send.mock.calls[0][0]).toEqual([{ page: "IPAS Sign-offs", visits: 1 }]);
  });
});

describe("cleanPageName", () => {
  it("keeps plain page names", () => {
    expect(cleanPageName("  Time Off & Overtime ")).toBe("Time Off & Overtime");
    expect(cleanPageName("Dashboard")).toBe("Dashboard");
  });
});
