import { beforeEach, describe, expect, it } from "vitest"
import { db } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import { pgrstError } from "@/test/db/schema"
import { makeEmployee, makeHrEmployee, makeOvertimeRequest, makeUndertimeRequest } from "@/test/factories"
import { stubOvertimeDecisionRpcs } from "@/test/stubs/overtimeRpc"
import { stubUndertimeDecisionRpcs } from "@/test/stubs/undertimeRpc"
import { offsetService } from "./offsetService"

/**
 * Overtime and undertime in the approval engine (#1524): what the services do (#1529: the engine is the only way to answer). The decision
 * itself, the hours, the credits and the refusals are proven in the policy tier (1524-approval-overtime-undertime);
 * here the check is that the old pages hand the answer to the engine, and that the module's own notices stop.
 */
describe("Overtime and undertime services hand every answer to the engine", () => {
  let employee
  let hr
  let calls

  beforeEach(() => {
    employee = makeEmployee({ name: "Ana Reyes", offset_hours_balance: 20 })
    hr = makeHrEmployee({ name: "HR Officer" })
    stubOvertimeDecisionRpcs()
    stubUndertimeDecisionRpcs()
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

  it("HR's yes on overtime goes to the engine with how it is credited and the fewer hours, and only for a waiting request", async () => {
    const row = makeOvertimeRequest({ employee_id: employee.id, status: "PENDING", hours: 4 })
    await offsetService.handleOvertimeDecision({ requestId: row.id, status: "APPROVED_OFFSET", approvedHours: 3, hrId: hr.id })
    expect(calls).toEqual([
      ["approval_answer", expect.objectContaining({
        p_type: "overtime", p_record: row.id, p_step: "hr", p_answer: "approved", p_detail: { approved_hours: 3, credit: "offset" }, p_seen_state: "waiting",
      })],
    ])
  })

  it("paid overtime says paid, and an undertime yes carries only the hours", async () => {
    const ot = makeOvertimeRequest({ employee_id: employee.id, status: "PENDING", hours: 4 })
    const ut = makeUndertimeRequest({ employee_id: employee.id, status: "PENDING", hours: 2 })
    await offsetService.handleOvertimeDecision({ requestId: ot.id, status: "APPROVED_PAID", approvedHours: 4, hrId: hr.id })
    await offsetService.handleUndertimeDecision({ requestId: ut.id, status: "APPROVED", approvedHours: 1.5, hrId: hr.id })
    expect(calls.map(([, a]) => [a.p_type, a.p_detail])).toEqual([
      ["overtime", { approved_hours: 4, credit: "paid" }],
      ["undertime", { approved_hours: 1.5 }],
    ])
  })

  it("the module's own notice to the applicant and the old audit line do not run, so nobody is told twice", async () => {
    const row = makeOvertimeRequest({ employee_id: employee.id, status: "PENDING", hours: 4 })
    await offsetService.handleOvertimeDecision({ requestId: row.id, status: "APPROVED_OFFSET", approvedHours: 4, hrId: hr.id })
    expect(db.rows("notifications").filter((n) => n.type === "OVERTIME_DECISION")).toHaveLength(0)
  })

  it("HR's undo is taken back through the engine, with a reason, for overtime and undertime", async () => {
    const ot = makeOvertimeRequest({ employee_id: employee.id, status: "APPROVED_OFFSET", hours: 4 })
    const ut = makeUndertimeRequest({ employee_id: employee.id, status: "APPROVED", hours: 2 })
    await offsetService.undoOvertimeDecision({ requestId: ot.id, hrId: hr.id })
    await offsetService.undoUndertimeDecision({ requestId: ut.id, hrId: hr.id })
    expect(calls).toEqual([
      ["approval_take_back", expect.objectContaining({ p_type: "overtime", p_record: ot.id, p_step: "hr", p_reason: expect.stringMatching(/\S/) })],
      ["approval_take_back", expect.objectContaining({ p_type: "undertime", p_record: ut.id, p_step: "hr", p_reason: expect.stringMatching(/\S/) })],
    ])
  })

  it("an undo from a stale page, when the request has changed since, is refused and nothing is taken back", async () => {
    const ot = makeOvertimeRequest({ employee_id: employee.id, status: "APPROVED_PAID", hours: 4 })
    await expect(offsetService.undoOvertimeDecision({ requestId: ot.id, hrId: hr.id, seenStatus: "APPROVED_OFFSET" })).rejects.toThrow(/changed since you opened it/)
    expect(calls).toEqual([])
    await offsetService.undoOvertimeDecision({ requestId: ot.id, hrId: hr.id, seenStatus: "APPROVED_PAID" })
    expect(calls).toHaveLength(1)
  })

  it("a decline from the old HR page, which has no reason box, is sent to the Approval Center and saves nothing", async () => {
    const row = makeOvertimeRequest({ employee_id: employee.id, status: "PENDING", hours: 4 })
    await expect(offsetService.handleOvertimeDecision({ requestId: row.id, status: "REJECTED", hrId: hr.id })).rejects.toThrow(/Approval Center/)
    await expect(offsetService.handleUndertimeDecision({ requestId: row.id, status: "REJECTED", hrId: hr.id })).rejects.toThrow(/Approval Center/)
    expect(calls).toEqual([])
  })

})
