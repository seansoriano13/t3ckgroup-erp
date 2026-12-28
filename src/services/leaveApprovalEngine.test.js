import { beforeEach, describe, expect, it } from "vitest"
import { stubRpc } from "@/test/msw/server"
import { pgrstError } from "@/test/db/schema"
import { makeEmployee, makeHrEmployee, makeOffsetLeave } from "@/test/factories"
import { stubOffsetLeaveDecisionRpcs } from "@/test/stubs/leaveDecisionRpc"
import { offsetService } from "./offsetService"
import { silService } from "./silService"

/**
 * Time off in the approval engine (#1523): what the services do (#1529: the engine is the only way to answer). The decision itself,
 * the balances and the refusals are proven in the policy tier (1523-approval-leave); here the check is that
 * the old pages hand the answer to the engine, and that the module's own notices stop.
 */
describe("Time off services hand every answer to the engine", () => {
  let employee
  let hr
  let calls

  beforeEach(() => {
    employee = makeEmployee({ name: "Ana Reyes", offset_hours_balance: 20 })
    hr = makeHrEmployee({ name: "HR Officer" })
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
    const row = makeOffsetLeave({ employee_id: employee.id, status: "PENDING", hours: 8 })
    await offsetService.handleOffsetLeaveDecision({ groupId: row.leave_group_id, status: "APPROVED", approvedHours: 5, hrId: hr.id })
    expect(calls).toEqual([
      ["approval_answer", expect.objectContaining({ p_type: "offset_leave", p_record: row.leave_group_id, p_step: "hr", p_answer: "approved", p_detail: { approved_hours: 5 } })],
    ])
  })

  it("HR's undo is taken back through the engine, with a reason", async () => {
    const row = makeOffsetLeave({ employee_id: employee.id, status: "APPROVED", hours: 8 })
    await offsetService.undoOffsetLeaveDecision({ groupId: row.leave_group_id, hrId: hr.id })
    expect(calls).toEqual([
      ["approval_take_back", expect.objectContaining({ p_type: "offset_leave", p_step: "hr", p_reason: expect.stringMatching(/\S/) })],
    ])
  })

  it("HR's no goes to the engine with its reason", async () => {
    const row = makeOffsetLeave({ employee_id: employee.id, status: "PENDING", hours: 8 })
    await offsetService.handleOffsetLeaveDecision({ groupId: row.leave_group_id, status: "REJECTED", hrNotes: "No cover that day", hrId: hr.id })
    expect(calls).toEqual([
      ["approval_answer", expect.objectContaining({ p_type: "offset_leave", p_step: "hr", p_answer: "declined", p_reason: "No cover that day" })],
    ])
  })

  it("a decline without a reason is refused and saves nothing", async () => {
    const row = makeOffsetLeave({ employee_id: employee.id, status: "PENDING", hours: 8 })
    await expect(silService.handleSilLeaveDecision({ groupId: row.leave_group_id, status: "REJECTED", hrId: hr.id })).rejects.toThrow(/needs a reason/)
    expect(calls).toEqual([])
  })

})
