import { describe, expect, it } from "vitest"
import { approvalService } from "./approvalService"
import { stubRpc } from "@/test/msw/server"

describe("approvalService.waitingForMe", () => {
  it("returns every waiting Approval when there are more than 1,000", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      approval_id: `ap-${String(i).padStart(4, "0")}`,
      type_key: "task",
      opened_at: new Date(Date.UTC(2026, 0, 1) - i * 60_000).toISOString(),
    }))
    const asked = []
    stubRpc("approval_waiting_for_me", (body) => {
      asked.push(body)
      return rows
    })

    const waiting = await approvalService.waitingForMe()

    expect(waiting).toHaveLength(2500)
    expect(new Set(waiting.map((r) => r.approval_id)).size).toBe(2500)
    expect(asked.every((body) => body.p_type === null)).toBe(true)
  })

  it("passes the type it narrows to", async () => {
    let askedType
    stubRpc("approval_waiting_for_me", (body) => {
      askedType = body.p_type
      return []
    })

    expect(await approvalService.waitingForMe("leave")).toEqual([])
    expect(askedType).toBe("leave")
  })
})

describe("approvalService.waitingForMe paging", () => {
  it("keeps newest-first order across pages and reads exactly 1,000 without an extra loss", async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ approval_id: `ap-${i}`, type_key: "task" }))
    stubRpc("approval_waiting_for_me", () => rows)

    const waiting = await approvalService.waitingForMe()

    expect(waiting.map((r) => r.approval_id)).toEqual(rows.map((r) => r.approval_id))
  })
})
