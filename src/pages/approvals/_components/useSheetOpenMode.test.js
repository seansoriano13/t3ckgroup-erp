import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSheetOpenMode } from "./useSheetOpenMode";

describe("useSheetOpenMode", () => {
  it("opens at once only when the open came from the keyboard", () => {
    const openRecord = vi.fn();
    const { result } = renderHook(() => useSheetOpenMode(openRecord));

    act(() => result.current.openItem({ id: "a" }, { keyboard: true }));
    expect(result.current.instant).toBe(true);
    expect(openRecord).toHaveBeenLastCalledWith("a");

    act(() => result.current.openItem({ id: "b" }, { keyboard: false }));
    expect(result.current.instant).toBe(false);

    act(() => result.current.openItem({ id: "c" }));
    expect(result.current.instant).toBe(false);
  });
});
