import { beforeEach, describe, expect, it, vi } from "vitest"
import { supabase } from "@/lib/supabase"
import { lwopService } from "./lwopService"
import { db, insertRow } from "@/test/db/store"
import { makeEmployee, makeHrEmployee, makeHead, makeLwopLeave, makeOffsetLeave } from "@/test/factories"
import { stubLwopLeaveDecisionRpcs } from "@/test/stubs/leaveDecisionRpc"
import { waitForNetworkIdle } from "@/test/network"
import { stubEdgeFunction } from "@/test/msw/server"
import { manilaToday } from "@/lib/manilaDate"

/**
 * LWOP is a record, not an entitlement: no path in this service may read or write a balance.
 * Every test that touches an employee row checks the balances are exactly as seeded.
 */
describe("lwopService.markLwopLeavesPrinted (#621)", () => {
  it("stamps every row of a group, and a single row by id", async () => {
    const hr = makeHrEmployee({ name: "HR Officer" })
    const emp = makeEmployee({ name: "Ana Reyes" })
    const groupId = crypto.randomUUID()
    const d1 = makeLwopLeave({ employee_id: emp.id, status: "APPROVED", leave_group_id: groupId, date: "2026-03-10" })
    const d2 = makeLwopLeave({ employee_id: emp.id, status: "APPROVED", leave_group_id: groupId, date: "2026-03-11" })
    const solo = makeLwopLeave({ employee_id: emp.id, status: "APPROVED", date: "2026-03-12" })

    await lwopService.markLwopLeavesPrinted({ groupId, hrId: hr.id })
    await lwopService.markLwopLeavesPrinted({ id: solo.id, hrId: hr.id })

    const rows = db.rows("lwop_leaves").filter((r) => [d1.id, d2.id, solo.id].includes(r.id))
    expect(rows).toHaveLength(3)
    expect(rows.every((r) => r.printed_by === hr.id && typeof r.printed_at === "string")).toBe(true)
  })
})

describe("lwopService", () => {
  let employee
  let hr
  let pushed

  const balances = (id) => {
    const e = db.rows("employees").find((row) => row.id === id)
    return { sil: e.sil_hours_balance, offset: e.offset_hours_balance }
  }

  beforeEach(() => {
    employee = makeEmployee({ name: "Ana Reyes", sil_hours_balance: 0, offset_hours_balance: 0, employment_status: "Probationary" })
    hr = makeHrEmployee({ name: "HR Officer" })
    stubLwopLeaveDecisionRpcs()
    pushed = []
    stubEdgeFunction("send-push", (body) => {
      pushed.push(body)
      return { success: true }
    })
  })

  describe("applying", () => {
    it("files a single day with no balance at all (and an ineligible status)", async () => {
      const row = await lwopService.applyLwopLeave({
        employeeId: employee.id,
        date: "2026-03-10",
        startTime: "09:00",
        endTime: "17:00",
        reason: "Family matter",
        employeeName: "Ana Reyes",
      })

      expect(row).toMatchObject({ status: "PENDING", hours: 7, reason: "Family matter" })
      expect(balances(employee.id)).toEqual({ sil: 0, offset: 0 })
      expect(await lwopService.getMyLwopLeaves(employee.id)).toHaveLength(1)
    })

    it("files a range as one row per day under a shared group", async () => {
      const rows = await lwopService.applyLwopLeaveRange({
        employeeId: employee.id,
        days: [
          { date: "2026-03-10", hours: 8 },
          { date: "2026-03-11", hours: 8 },
        ],
        reason: "Away",
        employeeName: "Ana Reyes",
      })

      expect(rows).toHaveLength(2)
      expect(new Set(rows.map((r) => r.leave_group_id)).size).toBe(1)
      expect(balances(employee.id)).toEqual({ sil: 0, offset: 0 })
    })

    it("routes to the head when one is given", async () => {
      const head = makeHead({ name: "Head" })
      const row = await lwopService.applyLwopLeave({
        employeeId: employee.id,
        date: "2026-03-10",
        startTime: "09:00",
        endTime: "17:00",
        reason: "Family matter",
        headId: head.id,
      })
      expect(row).toMatchObject({ head_id: head.id, head_status: "PENDING" })
    })

    it("refuses a window that overlaps another of the employee's applications that day", async () => {
      makeOffsetLeave({ employee_id: employee.id, date: "2026-03-10", startTime: "09:00", endTime: "13:00" })

      await expect(
        lwopService.applyLwopLeave({
          employeeId: employee.id,
          date: "2026-03-10",
          startTime: "11:00",
          endTime: "15:00",
          reason: "Clash",
        }),
      ).rejects.toThrow("overlaps with an existing application")
      expect(await lwopService.getMyLwopLeaves(employee.id)).toEqual([])
    })

    it("refuses a range day that already has another application, and an earlier LWOP counts", async () => {
      makeLwopLeave({ employee_id: employee.id, date: "2026-03-11" })

      await expect(
        lwopService.applyLwopLeaveRange({
          employeeId: employee.id,
          days: [
            { date: "2026-03-10", hours: 8 },
            { date: "2026-03-11", hours: 8 },
          ],
          reason: "Away",
        }),
      ).rejects.toThrow("An application already exists on 2026-03-11.")
    })

    it("writes an LWOP_LEAVE audit line (the approval engine tells HR, #1529)", async () => {
      await lwopService.applyLwopLeave({
        employeeId: employee.id,
        date: "2026-03-10",
        startTime: "09:00",
        endTime: "17:00",
        reason: "Family matter",
        employeeName: "Ana Reyes",
      })
      await waitForNetworkIdle()

      const audit = db.rows("system_audit_logs").find((e) => e.metadata?.event === "LWOP_LEAVE_APPLIED")
      expect(audit.entity_type).toBe("LWOP_LEAVE")
    })
  })

  it("signs HR's name, not the employee's, on the line for a leave HR files", async () => {
    // The database refuses a line written in someone else's name, and it was lost without a word.
    const spy = vi.spyOn(supabase.auth, "getSession").mockResolvedValue({ data: { session: { user: { email: hr.email } } } })
    await lwopService.applyLwopLeave({
      employeeId: employee.id,
      date: "2026-03-10",
      startTime: "09:00",
      endTime: "17:00",
      reason: "Absent",
      employeeName: "Ana Reyes",
    })
    await waitForNetworkIdle()
    spy.mockRestore()

    const audit = db.rows("system_audit_logs").find((e) => e.metadata?.event === "LWOP_LEAVE_APPLIED")
    expect(audit).toMatchObject({ author_id: hr.id, metadata: { employeeId: employee.id } })
  })

  describe("recording as approved (#620)", () => {
    it("files with the recorded mark, so nobody is asked to approve it", async () => {
      const day = { employeeId: employee.id, reason: "Absent", recorded: true }
      const one = await lwopService.applyLwopLeave({ ...day, date: "2026-03-10", startTime: "09:00", endTime: "17:00" })
      const [range] = await lwopService.applyLwopLeaveRange({ ...day, days: [{ date: "2026-03-11", hours: 8 }] })
      expect([one.recorded_by_hr, range.recorded_by_hr]).toEqual([true, true])
    })

    it("approves the group, notifies the employee, audits it and leaves balances alone", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id })

      const rows = await lwopService.recordLwopLeaveAsApproved({ groupId: leave.leave_group_id, hrId: hr.id })
      await waitForNetworkIdle()

      expect(rows[0]).toMatchObject({ status: "APPROVED", head_status: "APPROVED", recorded_by_hr: true, hr_processed_by: hr.id })
      expect(rows[0].hr_processed_at).toBeTruthy()
      expect(balances(employee.id)).toEqual({ sil: 0, offset: 0 })
      expect(pushed.some((n) => n.type === "LWOP_LEAVE_DECISION" && n.recipient_id === employee.id)).toBe(true)
      expect(db.rows("system_audit_logs").some((e) => e.entity_type === "LWOP_LEAVE" && e.metadata?.event === "LWOP_LEAVE_RECORDED_BY_HR")).toBe(true)
    })

    it("undo on a recorded group returns it to pending", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id })
      await lwopService.recordLwopLeaveAsApproved({ groupId: leave.leave_group_id, hrId: hr.id })

      const rows = await lwopService.undoLwopLeaveDecision({ groupId: leave.leave_group_id, hrId: hr.id })
      expect(rows[0]).toMatchObject({ status: "PENDING", hr_processed_by: null })
    })
  })

  describe("LWOP this month", () => {
    it("totals approved hours in the current Manila month only", async () => {
      const today = manilaToday()
      makeLwopLeave({ employee_id: employee.id, status: "APPROVED", date: today, hours: 8 })
      makeLwopLeave({ employee_id: employee.id, status: "APPROVED", date: today, hours: 4 })
      makeLwopLeave({ employee_id: employee.id, status: "PENDING", date: today, hours: 8 })
      makeLwopLeave({ employee_id: employee.id, status: "APPROVED", date: "2020-01-06", hours: 8 })

      const totals = await lwopService.getMonthlyLwopTotals()
      expect(totals[employee.id]).toBe(12)
    })

    it("counts every approved day this month, past the 1000-row cap", async () => {
      const today = manilaToday()
      for (let i = 0; i < 1100; i++) {
        insertRow("lwop_leaves", { employee_id: employee.id, date: today, status: "APPROVED", hours: 1, start_time: "09:00", end_time: "10:00", leave_group_id: `g-${i}`, reason: "Family matter" })
      }
      const totals = await lwopService.getMonthlyLwopTotals()
      expect(totals[employee.id]).toBe(1100)
    })
  })

  describe("deciding", () => {
    it("approves a group, stamps HR and leaves balances alone (the engine tells the employee, #1529)", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id })

      const rows = await lwopService.handleLwopLeaveDecision({ groupId: leave.leave_group_id, status: "APPROVED", hrId: hr.id })
      await waitForNetworkIdle()

      expect(rows[0]).toMatchObject({ status: "APPROVED", hr_processed_by: hr.id })
      expect(rows[0].hr_processed_at).toBeTruthy()
      expect(balances(employee.id)).toEqual({ sil: 0, offset: 0 })
    })

    it("refuses a group that is no longer pending", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id, status: "APPROVED" })
      await expect(
        lwopService.handleLwopLeaveDecision({ groupId: leave.leave_group_id, status: "REJECTED", hrNotes: "Not this time", hrId: hr.id }),
      ).rejects.toThrow("already been decided")
    })

    it("refuses while the head stage is not cleared, and allows it after an HR override", async () => {
      const head = makeHead({ name: "Head" })
      const leave = makeLwopLeave({ employee_id: employee.id, head_id: head.id, head_status: "PENDING" })

      await expect(
        lwopService.handleLwopLeaveDecision({ groupId: leave.leave_group_id, status: "APPROVED", hrId: hr.id }),
      ).rejects.toThrow("department head has not approved")

      db.internal.rowsOf("lwop_leaves").find((r) => r.id === leave.id).hr_override = true
      const rows = await lwopService.handleLwopLeaveDecision({ groupId: leave.leave_group_id, status: "APPROVED", hrId: hr.id })
      expect(rows[0].status).toBe("APPROVED")
    })

    it("undo returns the whole group to pending and clears the HR stamps", async () => {
      const groupId = crypto.randomUUID()
      makeLwopLeave({ employee_id: employee.id, date: "2026-03-10", leave_group_id: groupId })
      makeLwopLeave({ employee_id: employee.id, date: "2026-03-11", leave_group_id: groupId })
      await lwopService.handleLwopLeaveDecision({ groupId, status: "APPROVED", hrId: hr.id })

      const rows = await lwopService.undoLwopLeaveDecision({ groupId, hrId: hr.id })
      await waitForNetworkIdle()

      expect(rows).toHaveLength(2)
      for (const row of rows) {
        expect(row).toMatchObject({ status: "PENDING", hr_processed_by: null, hr_processed_at: null, approval_hash: null })
      }
      expect(balances(employee.id)).toEqual({ sil: 0, offset: 0 })
    })

    it("lists pending LWOP for HR only once the head stage has cleared", async () => {
      const head = makeHead({ name: "Head" })
      makeLwopLeave({ employee_id: employee.id, head_id: head.id, head_status: "PENDING" })
      const cleared = makeLwopLeave({ employee_id: employee.id, date: "2026-03-12" })

      const pending = await lwopService.getAllPendingLwopLeaves()
      expect(pending.map((r) => r.id)).toEqual([cleared.id])
      expect(await lwopService.getAllLwopLeaves()).toHaveLength(2)
    })
  })

  describe("withdrawing", () => {
    it("withdraws a pending group and tells HR", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id })

      const rows = await lwopService.cancelMyLwopLeave({ leaveId: leave.id, employeeId: employee.id })
      await waitForNetworkIdle()

      expect(rows[0].status).toBe("CANCELLED")
      expect(db.rows("notifications").some((n) => n.type === "LWOP_LEAVE_CANCELLED")).toBe(true)
      expect(db.rows("system_audit_logs").some((e) => e.metadata?.event === "LWOP_LEAVE_CANCELLED")).toBe(true)
      expect(balances(employee.id)).toEqual({ sil: 0, offset: 0 })
    })

    it("withdraws a pending group even when its dates are long past", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id, date: "2020-01-06" })
      const rows = await lwopService.cancelMyLwopLeave({ leaveId: leave.id, employeeId: employee.id })
      expect(rows[0].status).toBe("CANCELLED")
    })

    it("withdraws an approved group that starts today (Manila)", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id, status: "APPROVED", date: manilaToday() })
      const rows = await lwopService.cancelMyLwopLeave({ leaveId: leave.id, employeeId: employee.id })
      expect(rows[0].status).toBe("CANCELLED")
    })

    it("refuses an approved group whose first date has passed", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id, status: "APPROVED", date: "2020-01-06" })
      await expect(lwopService.cancelMyLwopLeave({ leaveId: leave.id, employeeId: employee.id })).rejects.toThrow(
        "has already been taken",
      )
    })

    it("refuses someone else's LWOP", async () => {
      const leave = makeLwopLeave({ employee_id: employee.id })
      const other = makeEmployee({ name: "Other" })
      await expect(lwopService.cancelMyLwopLeave({ leaveId: leave.id, employeeId: other.id })).rejects.toThrow("Unauthorized")
    })
  })
})

describe("the employee's own list for one month", () => {
  it("keeps every day of a leave that crosses the month's edge", async () => {
    const me = makeEmployee({ name: "Filer" })
    const group = crypto.randomUUID()
    for (const date of ["2026-03-30", "2026-03-31", "2026-04-01", "2026-04-02"]) {
      makeLwopLeave({ employee_id: me.id, status: "APPROVED", date, leave_group_id: group })
    }
    const rows = await lwopService.getMyLwopLeaves(me.id, "2026-03-01", "2026-04-01")
    expect(rows.map((r) => r.date).sort()).toEqual(["2026-03-30", "2026-03-31", "2026-04-01", "2026-04-02"])
  })
})
