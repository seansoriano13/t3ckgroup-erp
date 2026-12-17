import { stubRpc } from "@/test/msw/server"
import { db } from "@/test/db/store"
import { pgrstError } from "@/test/db/schema"

const rowsOf = (table) => db.internal.rowsOf(table)

/**
 * Issue #1529: a task is answered only through the approval engine. `approval_answer` and
 * `approval_take_back` live in Postgres (supabase/migrations/20270102111000_1521_approval_task.sql,
 * `_approval_task_apply`), which the fake database does not execute. This mirrors what one answer
 * (not a bulk one) writes onto the task, and refuses what the engine refuses, so a page test sees
 * the same row the real database would leave.
 *
 * The fake has no signed-in identity, so `actorId` stands in for get_employee_id(). Who may answer
 * and the Approval's own record are proven in the policy tier (1521-approval-task).
 */
export function stubTaskEngineRpcs({ actorId = null } = {}) {
  const taskOf = (id) => {
    const task = rowsOf("tasks").find((t) => t.id === id)
    if (!task) throw pgrstError("P0002", "Task not found.")
    if (actorId && task.logged_by === actorId) throw pgrstError("42501", "You cannot answer your own task.")
    return task
  }
  const wrong = (message) => pgrstError("22023", message)
  const now = () => new Date().toISOString()

  stubRpc("approval_answer", (args) => {
    if (args.p_type !== "task") throw wrong(`This stub answers tasks only, not ${args.p_type}.`)
    const task = taskOf(args.p_record)
    const reason = args.p_reason ?? null
    const at = now()

    if (args.p_step === "grade") {
      if (args.p_answer === "approved") {
        const grade = Number(args.p_detail?.grade)
        if (!Number.isInteger(grade) || grade < 1 || grade > 5) throw wrong("Pick a grade (1-5) before approving.")
        if (task.hr_verified) throw wrong("Cannot edit core details of a task that has already been verified by HR.")
        const fresh = ["INCOMPLETE", "AWAITING APPROVAL"].includes(task.status)
        const regrade = task.status === "COMPLETED" && task.evaluated_by
        if (!fresh && !regrade) {
          throw wrong("Invalid pipeline transition: can only approve tasks from INCOMPLETE or AWAITING APPROVAL")
        }
        Object.assign(task, {
          status: "COMPLETED", grade, remarks: reason ?? "", end_at: task.end_at ?? at,
          evaluated_by: actorId, evaluated_at: at, hr_verified: false, hr_verified_at: null,
          hr_remarks: task.hr_remarks ?? "", edited_by: actorId, edited_at: at,
        })
      } else if (args.p_answer === "returned") {
        if (!["INCOMPLETE", "AWAITING APPROVAL"].includes(task.status)) {
          throw wrong("Invalid pipeline transition: can only reject tasks from INCOMPLETE or AWAITING APPROVAL")
        }
        Object.assign(task, {
          status: "NOT APPROVED", grade: 0, remarks: reason, evaluated_by: actorId, evaluated_at: at,
          hr_verified: false, hr_verified_at: null, hr_remarks: "", edited_by: actorId, edited_at: at,
        })
      } else {
        throw wrong("A task's grade step takes approve or return.")
      }
      return { ok: true }
    }

    if (args.p_answer === "approved") {
      if (task.status === "NOT APPROVED") throw wrong("HR already answered this task: it was returned, and the employee resubmits it first.")
      if (task.hr_verified) throw wrong("HR already answered this task: it is verified.")
      if (task.status !== "COMPLETED") throw wrong("Invalid pipeline transition: HR verify requires status=COMPLETE and hrVerified=false")
      if (!task.evaluated_by) throw wrong("Invalid pipeline state: HR verification requires evaluatedBy")
      Object.assign(task, { hr_verified: true, hr_verified_at: at, hr_remarks: reason ?? "", edited_by: actorId, edited_at: at })
    } else if (args.p_answer === "returned") {
      if (task.status !== "COMPLETED" || task.hr_verified) {
        throw wrong("Invalid pipeline transition: HR reject requires status=COMPLETE and hrVerified=false")
      }
      Object.assign(task, {
        status: "NOT APPROVED", hr_verified: false, hr_verified_at: null, hr_remarks: reason, edited_by: actorId, edited_at: at,
      })
    } else {
      throw wrong("A task's HR step takes verify or return.")
    }
    return { ok: true }
  })

  stubRpc("approval_take_back", (args) => {
    if (args.p_type !== "task") throw wrong(`This stub answers tasks only, not ${args.p_type}.`)
    const task = taskOf(args.p_record)
    const at = now()
    if (args.p_step === "grade") {
      if (!["COMPLETED", "NOT APPROVED"].includes(task.status)) throw wrong("Nothing to undo: this task has not been graded or returned.")
      if (task.hr_verified) throw wrong("Undo the HR verification first.")
      Object.assign(task, {
        status: "AWAITING APPROVAL", grade: 0, remarks: "", hr_verified: false, hr_verified_at: null,
        evaluated_by: null, evaluated_at: null, edited_by: actorId, edited_at: at,
      })
      return { ok: true }
    }
    if (task.status !== "COMPLETED" || !task.hr_verified) {
      throw wrong("Invalid pipeline transition: HR undo requires status=COMPLETE and hrVerified=true")
    }
    Object.assign(task, { hr_verified: false, hr_verified_at: null, hr_remarks: "", edited_by: actorId, edited_at: at })
    return { ok: true }
  })
}
