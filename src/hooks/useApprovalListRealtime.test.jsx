import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHookWithQuery } from "@/test/support"
import { approvalWaitingKey } from "@/components/approval/approvalKeys"
import { APPROVAL_SIGNAL_DEBOUNCE_MS, useApprovalListRealtime } from "./useApprovalListRealtime"

// Realtime is inert under test (docs/testing.md), so the shared hook is replaced and its handler called directly.
const live = vi.hoisted(() => ({ table: null, onSignal: null }))
vi.mock("./useTableRealtime", () => ({
  useTableRealtime: (table, { onSignal }) => Object.assign(live, { table, onSignal }),
}))

const announce = (id) => live.onSignal({ event: "UPDATE", payload: { id } })

describe("useApprovalListRealtime", () => {
  let invalidate

  beforeEach(() => {
    vi.useFakeTimers()
    const { client } = renderHookWithQuery(() => useApprovalListRealtime("head-1"))
    client.setQueryData(approvalWaitingKey("head-1"), [{ approval_id: "a-1" }, { approval_id: "a-2" }])
    invalidate = vi.spyOn(client, "invalidateQueries")
  })
  afterEach(() => vi.useRealTimers())

  it("listens to the approvals table", () => {
    expect(live.table).toBe("approvals")
  })

  it("reads the list again, once, when requests on it stop waiting", () => {
    announce("a-1")
    announce("a-2")
    vi.advanceTimersByTime(APPROVAL_SIGNAL_DEBOUNCE_MS)

    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: approvalWaitingKey("head-1") })
  })

  it("leaves the list alone for a request that is not on it", () => {
    announce("someone-elses")
    vi.advanceTimersByTime(APPROVAL_SIGNAL_DEBOUNCE_MS)

    expect(invalidate).not.toHaveBeenCalled()
  })
})
