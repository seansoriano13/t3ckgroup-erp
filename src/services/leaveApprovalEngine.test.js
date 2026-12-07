import { beforeEach, describe, expect, it } from "vitest"
import { db } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import { pgrstError } from "@/test/db/schema"
import { makeEmployee, makeHead, makeHrEmployee, makeOffsetLeave } from "@/test/factories"
import { stubOffsetLeaveDecisionRpcs } from "@/test/stubs/leaveDecisionRpc"
import { offsetService } from "./offsetService"
import { silService } from "./silService"
import { decideHeadApproval } from "./headApprovalService"
import { broadcastToHrUnlessEngine } from "./leaveApprovalEngine"

/**
 * Time off in the approval engine (#1523): what the old services do once a type is Live. The decision itself,
 * the balances and the refusals are proven in the policy tier (1523-approval-leave); here the check is that
 * the old pages hand the answer to the engine, and that the module's own notices stop.
 */
describe("Time off services once the type is Live", () => {
  let employee
  let hr
  let head
  let calls

  const live = (mode = "live") => stubRpc("approval_mode", () => mode)

  beforeEach(() => {
    employee = makeEmployee({ name: "Ana Reyes", offset_hours_balance: 20 })
    hr = makeHrEmployee({ name: "HR Officer" })
    head = makeHead({ name: "Department Head" })
    stubOffsetLeaveDecisionRpcs()
    calls = []
    stubRpc("approval_answer", (args) => {
      calls.push(["approval_answer", args])
      if (args.p_answer === "declined" && !String(args.p_reason || "").trim()) throw pgrstError("22023", "a decline needs a reason")
      return { state: args.p_answer }
    })
    stubRpc("approval_take_back", (args) => {
      calls.push(["approval_take_back", args])
      return { state: "waiting" }
    })
  })

  it("HR's yes goes to the engine, with fewer hours as the module's detail", async () => {
    live()
    const row = makeOffsetLeave({ employee_id: employee.id, status: "PENDING", hours: 8 })
    await offsetService.handleOffsetLeaveDecision({ groupId: row.leave_group_id, status: "APPROVED", approvedHours: 5, hrId: hr.id })
    expect(calls).toEqual([
      ["approval_answer", expect.objectContaining({ p_type: "offset_leave", p_record: row.leave_group_id, p_step: "hr", p_answer: "approved", p_detail: { approved_hours: 5 } })],
    ])
  })

  it("HR's undo is taken back through the engine, with a reason", async () => {
    live()
    const row = makeOffsetLeave({ employee_id: employee.id, status: "APPROVED", hours: 8 })
    await offsetService.undoOffsetLeaveDecision({ groupId: row.leave_group_id, hrId: hr.id })
    expect(calls).toEqual([
      ["approval_take_back", expect.objectContaining({ p_type: "offset_leave", p_step: "hr", p_reason: expect.stringMatching(/\S/) })],
    ])
  })

  it("a decline from the old HR page, which has no reason box, is sent to the Approval Center and saves nothing", async () => {
    live()
    const row = makeOffsetLeave({ employee_id: employee.id, status: "PENDING", hours: 8 })
    await expect(silService.handleSilLeaveDecision({ groupId: row.leave_group_id, status: "REJECTED", hrId: hr.id })).rejects.toThrow(/Approval Center/)
    expect(calls).toEqual([])
  })

  it("the head's answer goes to the engine at the head step", async () => {
    live()
    const row = makeOffsetLeave({ employee_id: employee.id, status: "PENDING", head_id: head.id, head_status: "PENDING", hours: 8 })
    await decideHeadApproval({ table: "offset_leaves", matchColumn: "leave_group_id", matchValue: row.leave_group_id, headId: head.id, status: "APPROVED", headNote: "" })
    expect(calls).toEqual([["approval_answer", expect.objectContaining({ p_type: "offset_leave", p_step: "head", p_answer: "approved", p_reason: null })]])
  })

  it("the module's own 'new request' notice to HR stops once Live, and runs while Off", async () => {
    live()
    await broadcastToHrUnlessEngine("offset_leave", { sender_id: employee.id, type: "OFFSET_LEAVE_REQUEST", title: "New Offset Request", message: "x", reference_id: "g1" })
    expect(db.rows("notifications").filter((n) => n.type === "OFFSET_LEAVE_REQUEST")).toHaveLength(0)
    live("off")
    await broadcastToHrUnlessEngine("offset_leave", { sender_id: employee.id, type: "OFFSET_LEAVE_REQUEST", title: "New Offset Request", message: "x", reference_id: "g1" })
    expect(db.rows("notifications").filter((n) => n.type === "OFFSET_LEAVE_REQUEST").length).toBeGreaterThan(0)
  })
})
