import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHeldValue } from "./useHeldValue";

describe("useHeldValue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("holds the last value after close, then clears on release", () => {
    const { result, rerender } = renderHook(({ v }) => useHeldValue(v), { initialProps: { v: "now" } });
    rerender({ v: null });
    expect(result.current.held).toBe("now");
    act(() => result.current.release());
    expect(result.current.held).toBeNull();
  });

  it("clears by timer when no transitionend arrives", () => {
    const { result, rerender } = renderHook(({ v }) => useHeldValue(v, 450), { initialProps: { v: "now" } });
    rerender({ v: null });
    act(() => vi.advanceTimersByTime(449));
    expect(result.current.held).toBe("now");
    act(() => vi.advanceTimersByTime(2));
    expect(result.current.held).toBeNull();
  });

  it("reopening mid-close cancels the clear and swaps the value", () => {
    const { result, rerender } = renderHook(({ v }) => useHeldValue(v, 450), { initialProps: { v: "now" } });
    rerender({ v: null });
    act(() => vi.advanceTimersByTime(300));
    rerender({ v: "items" });
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.held).toBe("items");
  });
});
