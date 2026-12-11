import { stubRpc } from "@/test/msw/server"
import { db } from "@/test/db/store"
import { pgrstError } from "@/test/db/schema"

const rowsOf = (table) => db.internal.rowsOf(table)

/**
 * The approval engine's rate step for a Group Task (`_approval_group_task_apply`; the old
 * `group_task_rate_members` function was dropped in #1529). The fake database does not execute it, so
 * this mirrors it against the in-memory store: every grade and the move to HR_PENDING are written
 * together, and a member of another Group Task refuses the lot. The fake engine
 * (approvalEngineApply.js) forwards the rate step here, so it keeps this RPC name.
 *
 * The fake has no signed-in identity, so `actorId` stands in for get_employee_id(); without it the
 * caller check is skipped. `canManage` stands in for can_manage_group_tasks(). Who may rate is proven
 * in the policy tier (1404-task-review-guards.test.js).
 */
export function stubGroupTaskRateRpc({ actorId = null, canManage = false } = {}) {
  stubRpc("group_task_rate_members", (args) => {
    const task = rowsOf("committee_tasks").find((t) => t.id === args.p_group_task_id)
    if (!task) throw pgrstError("P0002", "Group Task not found")
    if (actorId && (task.evaluator_id ?? task.created_by) !== actorId && !canManage) {
      throw pgrstError("42501", "Only the evaluator can rate this Group Task")
    }
    if (["HR_VERIFIED", "CANCELLED"].includes(task.status)) {
      throw pgrstError("P0001", "This Group Task can no longer be rated")
    }
    const ratings = args.p_ratings
    if (!Array.isArray(ratings) || ratings.length === 0) throw pgrstError("22023", "Give at least one rating")

    // Check every member first, so one stranger leaves nothing changed (the SQL rolls back).
    const members = ratings.map((r) => {
      const member = rowsOf("committee_task_members").find(
        (m) => m.id === r.member_id && m.committee_task_id === args.p_group_task_id,
      )
      if (!member) throw pgrstError("22023", `Member ${r.member_id} is not on this Group Task`)
      return [member, r]
    })

    const now = new Date().toISOString()
    for (const [member, r] of members) {
      Object.assign(member, {
        grade: r.grade,
        grade_remarks: r.grade_remarks ?? null,
        rated_at: now,
        // With no identity to read, the evaluator is taken to be the one rating.
        rated_by: actorId ?? task.evaluator_id ?? task.created_by,
      })
    }
    Object.assign(task, { status: "HR_PENDING", hr_remarks: null })
    return members.length
  })
}
