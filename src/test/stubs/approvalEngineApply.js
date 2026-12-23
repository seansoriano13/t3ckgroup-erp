import { stubRpc } from "@/test/msw/server"
import { stubs } from "@/test/msw/postgrest"
import { db, insertRow, updateRow } from "@/test/db/store"
import { fullAccess } from "@/test/db/access"
import { pgrstError } from "@/test/db/schema"

const rowsOf = (table) => db.internal.rowsOf(table)
const findRow = (table, id) => rowsOf(table).find((row) => row.id === id)
const now = () => new Date().toISOString()

/**
 * The approval engine's one answer (#1529) on the fake database, for the types whose services the unit tests
 * drive: time off, tasks and Group Tasks. The real engine answers through `approval_answer`, and its Apply step
 * calls the module's own function, so this fake hands each answer to the module's fake function (the
 * decide_* stubs) or makes the same change the Apply step makes. Who is asked, the reason rule and two
 * answers at once are proven in the policy tier (1521-1524 and the shared contract).
 *
 * The fake has no signed-in identity: `actAs(id)` names who answers. Without it, HR's steps are answered by the
 * newest HR employee and a head's grade by the task's head (else the newest head), which is what nearly every
 * test means.
 */
let actor = null
export const actAs = (id) => {
  actor = id
}

const newestHead = () =>
  rowsOf("employees")
    .filter((e) => e.is_head)
    .at(-1)?.id ?? null

const newestHr = () =>
  rowsOf("employees")
    .filter((e) => fullAccess(e).hr || fullAccess(e).super_admin)
    .at(-1)?.id ?? null

const call = async (name, args) => {
  const handler = stubs.rpc.get(name)
  if (!handler) throw pgrstError("PGRST202", `Could not find the function public.${name} in the schema cache`)
  return handler(args)
}

const LEAVE = {
  sil_leave: { table: "sil_leaves", decide: "decide_sil_leave_decision", undo: "undo_sil_leave_decision" },
  offset_leave: { table: "offset_leaves", decide: "decide_offset_leave_decision", undo: "undo_offset_leave_decision" },
  lwop_leave: { table: "lwop_leaves", decide: "decide_lwop_leave_decision", undo: "undo_lwop_leave_decision" },
}
const ROW = {
  overtime: { table: "overtime_requests", decide: "decide_overtime_request", undo: "undo_overtime_decision" },
  undertime: { table: "undertime_requests", decide: "decide_undertime_request", undo: "undo_undertime_decision" },
}
const ROW_STATUS = { offset: "APPROVED_OFFSET", paid: "APPROVED_PAID" }

const needsReason = (answer, reason) => {
  if (answer !== "approved" && answer !== "taken_back" && !String(reason ?? "").trim()) {
    throw pgrstError("22023", "approval_answer: a decline needs a reason")
  }
}

async function timeOffHead(table, match, answer, reason, by) {
  const rows = rowsOf(table).filter(match)
  for (const row of rows) {
    updateRow(table, row, { head_status: answer === "approved" ? "APPROVED" : "REJECTED", head_note: reason ?? null, head_decided_at: now(), head_id: row.head_id ?? by })
  }
}

/** The head's step comes first: HR is asked only once the head approved, or HR overrode it. */
function headFirst(rows, answer) {
  const row = rows[0]
  if (answer === "approved" && row?.head_status && row.head_status !== "APPROVED" && !row.hr_override) {
    throw pgrstError("42501", "approval_answer: the department head has not approved this request yet")
  }
}

async function applyLeave(type, { p_record, p_step, p_answer, p_reason, p_detail }) {
  const t = LEAVE[type]
  if (p_step === "head") return timeOffHead(t.table, (r) => r.leave_group_id === p_record, p_answer, p_reason, actor)
  headFirst(rowsOf(t.table).filter((r) => r.leave_group_id === p_record), p_answer)
  return call(t.decide, {
    p_group_id: p_record,
    p_status: p_answer === "approved" ? "APPROVED" : "REJECTED",
    p_hr_notes: p_reason ?? null,
    p_hr_id: actor ?? newestHr(),
    ...(type === "offset_leave" ? { p_approved_hours: p_detail?.approved_hours ?? null } : {}),
  })
}

async function applyRow(type, { p_record, p_step, p_answer, p_reason, p_detail }) {
  const t = ROW[type]
  if (p_step === "head") return timeOffHead(t.table, (r) => r.id === p_record, p_answer, p_reason, actor)
  headFirst(rowsOf(t.table).filter((r) => r.id === p_record), p_answer)
  const status = p_answer !== "approved" ? "REJECTED" : ROW_STATUS[p_detail?.credit] ?? "APPROVED"
  return call(t.decide, {
    p_request_id: p_record,
    p_status: status,
    p_approved_hours: p_detail?.approved_hours ?? null,
    p_hr_notes: p_reason ?? null,
    p_hr_id: actor ?? newestHr(),
  })
}

const refuse = (message) => {
  throw pgrstError("22023", message)
}

/** The Apply step of a task (_approval_task_apply): the head's grade, then HR's verification. */
function applyTask({ p_record, p_step, p_answer, p_reason, p_detail }) {
  const t = findRow("tasks", p_record)
  if (!t) throw pgrstError("P0002", "Task not found.")
  const by = actor ?? (p_step === "grade" ? t.reported_to ?? newestHead() : newestHr())
  const stamp = { edited_by: by, edited_at: now() }
  // Who is asked: a head (or the task's own head, or a Super Admin) grades; HR or a Super Admin verifies.
  const person = findRow("employees", by)
  const held = fullAccess(person)
  const asked = p_step === "grade"
    ? person?.is_head || held.super_admin || t.reported_to === by
    : held.hr || held.super_admin
  if (!asked) throw pgrstError("42501", "approval_answer: you are not asked at this step")
  if (p_step === "grade") {
    if (p_answer === "approved") {
      const grade = Number(p_detail?.grade)
      if (!Number.isInteger(grade) || grade < 1 || grade > 5) refuse("Pick a grade (1-5) before approving.")
      if (t.hr_verified) refuse("Cannot edit core details of a task that has already been verified by HR.")
      if (["INCOMPLETE", "AWAITING APPROVAL"].includes(t.status) || (t.status === "COMPLETED" && t.evaluated_by)) {
        updateRow("tasks", t, {
          status: "COMPLETED", grade, remarks: p_reason ?? "", end_at: t.end_at ?? now(),
          evaluated_by: by, evaluated_at: now(), hr_verified: false, hr_verified_at: null, ...stamp,
        })
        return
      }
      refuse("Invalid pipeline transition: can only approve tasks from INCOMPLETE or AWAITING APPROVAL")
    }
    if (p_answer === "returned") {
      if (!["INCOMPLETE", "AWAITING APPROVAL"].includes(t.status)) {
        refuse("Invalid pipeline transition: can only reject tasks from INCOMPLETE or AWAITING APPROVAL")
      }
      updateRow("tasks", t, { status: "NOT APPROVED", grade: 0, remarks: p_reason, evaluated_by: by, evaluated_at: now(), hr_verified: false, hr_verified_at: null, hr_remarks: "", ...stamp })
      return
    }
    if (!["COMPLETED", "NOT APPROVED"].includes(t.status)) refuse("Nothing to undo: this task has not been graded or returned.")
    if (t.hr_verified) refuse("Undo the HR verification first.")
    updateRow("tasks", t, { status: "AWAITING APPROVAL", grade: 0, remarks: "", hr_verified: false, hr_verified_at: null, evaluated_by: null, evaluated_at: null, ...stamp })
    return
  }
  if (p_answer === "approved") {
    if (t.status === "NOT APPROVED") refuse("HR already answered this task: it was returned, and the employee resubmits it first.")
    if (t.hr_verified) refuse("HR already answered this task: it is verified.")
    if (t.status !== "COMPLETED") refuse("Invalid pipeline transition: HR verify requires status=COMPLETE and hrVerified=false")
    if (!t.evaluated_by) refuse("Invalid pipeline state: HR verification requires evaluatedBy")
    updateRow("tasks", t, { hr_verified: true, hr_verified_at: now(), hr_remarks: p_reason ?? "", ...stamp })
    return
  }
  if (p_answer === "returned") {
    if (t.status !== "COMPLETED" || t.hr_verified) refuse("Invalid pipeline transition: HR reject requires status=COMPLETE and hrVerified=false")
    updateRow("tasks", t, { status: "NOT APPROVED", hr_verified: false, hr_verified_at: null, hr_remarks: p_reason, ...stamp })
    return
  }
  if (t.status !== "COMPLETED" || !t.hr_verified) refuse("Invalid pipeline transition: HR undo requires status=COMPLETE and hrVerified=true")
  updateRow("tasks", t, { hr_verified: false, hr_verified_at: null, hr_remarks: "", ...stamp })
}

/** The Apply step of a Group Task (_approval_group_task_apply): the Evaluator's ratings, then HR's verification. */
async function applyGroupTask({ p_record, p_step, p_answer, p_reason, p_detail }) {
  if (p_step === "rate") return call("group_task_rate_members", { p_group_task_id: p_record, p_ratings: p_detail?.ratings ?? [] })
  const t = findRow("committee_tasks", p_record)
  if (!t) throw pgrstError("P0002", "Group Task not found")
  if (t.status === "HR_VERIFIED") refuse("HR already answered this Group Task: it is verified.")
  if (t.status !== "HR_PENDING") refuse("Invalid pipeline transition: HR verification requires status=HR_PENDING")
  if (p_answer === "approved") {
    updateRow("committee_tasks", t, { status: "HR_VERIFIED", hr_verified: true, hr_verified_at: now(), hr_verified_by: actor ?? newestHr(), hr_remarks: p_reason ?? "" })
    return
  }
  for (const m of rowsOf("committee_task_members").filter((m) => m.committee_task_id === p_record)) {
    updateRow("committee_task_members", m, { status: "PENDING", grade: null, grade_remarks: null, rated_at: null, rated_by: null })
  }
  updateRow("committee_tasks", t, { status: "ACTIVE", hr_remarks: p_reason })
}

async function answer(args) {
  const type = args.p_type
  needsReason(args.p_answer, args.p_reason)
  if (LEAVE[type]) await applyLeave(type, args)
  else if (ROW[type]) await applyRow(type, args)
  else if (type === "task") applyTask(args)
  else if (type === "group_task") await applyGroupTask(args)
  else throw pgrstError("PGRST202", `approval_answer: the fake engine does not answer ${type}`)
  return { state: args.p_answer === "approved" ? "approved" : args.p_answer }
}

async function takeBack(args) {
  if (!String(args.p_reason ?? "").trim()) throw pgrstError("22023", "approval_take_back: needs a reason")
  const type = args.p_type
  if (LEAVE[type]) {
    const by = actor ?? newestHr()
    const res = await call(LEAVE[type].undo, { p_group_id: args.p_record, p_hr_id: by })
    // As the engine's take-back does: a SIL refund withheld (the person is no longer eligible) is flagged for HR.
    if (res?.refund_withheld) {
      insertRow("system_audit_logs", {
        author_id: by,
        type: "SYSTEM",
        entity_type: "SIL_LEAVE",
        entity_id: String(args.p_record),
        content: `SIL refund withheld: ${res.total_hours} hrs were NOT credited back to ${res.employee_name ?? "the employee"} because their current employment status ("${res.employment_status ?? "—"}") is not SIL-eligible. Review manually if this balance needs correcting.`,
        metadata: { event: "SIL_REFUND_ANOMALY", employeeId: res.employee_id },
      })
    }
    return res
  }
  if (ROW[type]) return call(ROW[type].undo, { p_request_id: args.p_record, p_hr_id: actor ?? newestHr() })
  if (type === "task") return applyTask({ ...args, p_answer: "taken_back" })
  throw pgrstError("PGRST202", `approval_take_back: the fake engine does not take back ${type}`)
}

const many = (one) => async ({ p_type, p_items }) => {
  const results = []
  for (const item of p_items ?? []) {
    try {
      await one({ p_type, p_record: item.record, p_step: item.step, p_answer: item.answer, p_reason: item.reason ?? null, p_detail: item.detail ?? {} })
      results.push({ record: item.record, ok: true, error: null })
    } catch (err) {
      results.push({ record: item.record, ok: false, error: err?.message ?? String(err) })
    }
  }
  return results
}

/** Registered before every test (setup.harness.js); a test that needs other behaviour stubs over it. */
export function stubApprovalEngineApply() {
  actor = null
  stubRpc("approval_answer", answer)
  stubRpc("approval_take_back", takeBack)
  stubRpc("approval_answer_many", many(answer))
  stubRpc("approval_take_back_many", many(takeBack))
}
