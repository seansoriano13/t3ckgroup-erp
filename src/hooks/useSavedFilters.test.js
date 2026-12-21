import { renderHook, act } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useSavedFilters } from "./useSavedFilters"

/**
 * "Save my current filters as my default for this page" (issue #205), the
 * same localStorage mechanism the sidebar uses for its remembered accordion
 * state (ADR 0001) — per-user, per-page, read once and written only on an
 * explicit save or clear.
 */
describe("useSavedFilters", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it("starts from the page's own defaults when nothing is saved", () => {
    const { result } = renderHook(() => useSavedFilters("tasks", "user-1", { crmOnly: false }))

    expect(result.current.initial).toEqual({ crmOnly: false })
    expect(result.current.hasSavedDefault).toBe(false)
  })

  it("saves the current filters as the default", () => {
    const { result } = renderHook(() => useSavedFilters("tasks", "user-1", { crmOnly: false }))

    act(() => result.current.saveDefault({ crmOnly: true }))

    expect(result.current.hasSavedDefault).toBe(true)
    expect(JSON.parse(localStorage.getItem("erp_saved_filters_tasks_user-1"))).toEqual({
      crmOnly: true,
    })
  })

  it("reads back a saved default merged over the page defaults on next mount", () => {
    localStorage.setItem("erp_saved_filters_tasks_user-1", JSON.stringify({ crmOnly: true }))

    const { result } = renderHook(() =>
      useSavedFilters("tasks", "user-1", { crmOnly: false, statusFilter: "ALL" }),
    )

    expect(result.current.initial).toEqual({ crmOnly: true, statusFilter: "ALL" })
    expect(result.current.hasSavedDefault).toBe(true)
  })

  it("clears a saved default back to the page's own default", () => {
    localStorage.setItem("erp_saved_filters_tasks_user-1", JSON.stringify({ crmOnly: true }))
    const { result } = renderHook(() => useSavedFilters("tasks", "user-1", { crmOnly: false }))

    act(() => result.current.clearDefault())

    expect(result.current.hasSavedDefault).toBe(false)
    expect(localStorage.getItem("erp_saved_filters_tasks_user-1")).toBeNull()
  })

  it("keeps different users' saved defaults separate", () => {
    localStorage.setItem("erp_saved_filters_tasks_user-1", JSON.stringify({ crmOnly: true }))

    const { result } = renderHook(() => useSavedFilters("tasks", "user-2", { crmOnly: false }))

    expect(result.current.initial).toEqual({ crmOnly: false })
    expect(result.current.hasSavedDefault).toBe(false)
  })

  it("falls back to the page default for a filter missing from, or null in, the saved default", () => {
    localStorage.setItem("erp_saved_filters_tasks_user-1", JSON.stringify({ crmOnly: true, deptFilter: null }))

    const { result } = renderHook(() =>
      useSavedFilters("tasks", "user-1", { crmOnly: false, deptFilter: "IT", statusFilter: "ALL" }),
    )

    expect(result.current.initial).toEqual({ crmOnly: true, deptFilter: "IT", statusFilter: "ALL" })
    expect(result.current.isDirty({ crmOnly: true, deptFilter: "IT", statusFilter: "ALL" })).toBe(false)
  })

  it("calls the filters changed only when they differ from the saved default", () => {
    const { result } = renderHook(() => useSavedFilters("tasks", "user-1", { crmOnly: false, tags: [] }))
    expect(result.current.isDirty({ crmOnly: true, tags: [] })).toBe(false)

    act(() => result.current.saveDefault({ crmOnly: true, tags: ["a"] }))

    expect(result.current.isDirty({ crmOnly: true, tags: ["a"] })).toBe(false)
    expect(result.current.isDirty({ crmOnly: false, tags: ["a"] })).toBe(true)
    expect(result.current.isDirty({ crmOnly: true, tags: ["a", "b"] })).toBe(true)
  })

  describe("a saved date on today's period follows the calendar", () => {
    const period = { timeframe: "timeframe", value: "selectedDateFilter" }
    const defaults = { timeframe: "YEARLY", selectedDateFilter: "", statusFilter: "ALL" }
    const key = "erp_saved_filters_tasks_user-1"
    afterEach(() => vi.useRealTimers())

    it("saved on this year, opens on the new year once it turns", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date(2026, 11, 21, 10))
      const first = renderHook(() => useSavedFilters("tasks", "user-1", defaults, { period }))
      act(() => first.result.current.saveDefault({ timeframe: "YEARLY", selectedDateFilter: "2026", statusFilter: "ALL" }))
      expect(first.result.current.isDirty({ timeframe: "YEARLY", selectedDateFilter: "2026", statusFilter: "ALL" })).toBe(false)

      vi.setSystemTime(new Date(2027, 0, 2, 9))
      const next = renderHook(() => useSavedFilters("tasks", "user-1", defaults, { period }))
      expect(next.result.current.initial.selectedDateFilter).toBe("2027")
      expect(next.result.current.isDirty({ timeframe: "YEARLY", selectedDateFilter: "2027", statusFilter: "ALL" })).toBe(false)
    })

    it("keeps a month picked from another period as that month", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date(2026, 11, 21, 10))
      const first = renderHook(() => useSavedFilters("tasks", "user-1", defaults, { period }))
      act(() => first.result.current.saveDefault({ timeframe: "MONTHLY", selectedDateFilter: "2026-03", statusFilter: "ALL" }))

      vi.setSystemTime(new Date(2027, 0, 2, 9))
      const next = renderHook(() => useSavedFilters("tasks", "user-1", defaults, { period }))
      expect(next.result.current.initial.selectedDateFilter).toBe("2026-03")
    })

    it("reads an older saved default that is still today's month as the current month from then on", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date(2026, 11, 21, 10))
      localStorage.setItem(key, JSON.stringify({ timeframe: "MONTHLY", selectedDateFilter: "2026-12", statusFilter: "ALL" }))
      const first = renderHook(() => useSavedFilters("tasks", "user-1", defaults, { period }))
      expect(first.result.current.initial.selectedDateFilter).toBe("2026-12")

      vi.setSystemTime(new Date(2027, 0, 5, 9))
      const next = renderHook(() => useSavedFilters("tasks", "user-1", defaults, { period }))
      expect(next.result.current.initial.selectedDateFilter).toBe("2027-01")
    })

    it("leaves pages without a period filter as they were", () => {
      localStorage.setItem(key, JSON.stringify({ timeframe: "YEARLY", selectedDateFilter: "2026", statusFilter: "ALL" }))
      const { result } = renderHook(() => useSavedFilters("tasks", "user-1", defaults))
      expect(result.current.initial.selectedDateFilter).toBe("2026")
      expect(JSON.parse(localStorage.getItem(key)).selectedDateFilter).toBe("2026")
    })
  })
})
