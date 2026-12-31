import { stubRpc } from "@/test/msw/server"
import { db, deleteRows, insertRow, updateRow } from "@/test/db/store"
import { pgrstError } from "@/test/db/schema"

const rowsOf = (table) => db.internal.rowsOf(table)

/**
 * group_task_add_member, group_task_set_member_status and group_task_remove_member live in Postgres
 * (20270209100000), which the fake database does not execute. These mirror what the service depends on: the member
 * change and the task's move to its next status are one call. The fake has no signed-in identity, so who may do it,
 * and what happens when two people do it at once, are proven in the policy tier (group-task-member-races.test.js).
 */
export function stubGroupTaskMemberRpcs() {
  const taskOf = (id) => rowsOf("committee_tasks").find((t) => t.id === id)
  const membersOf = (id) => rowsOf("committee_task_members").filter((m) => m.committee_task_id === id)
  const allDone = (id) => membersOf(id).length > 0 && membersOf(id).every((m) => m.status === "DONE")
  const move = (task, status) => {
    updateRow("committee_tasks", task, {
      status,
      awaiting_evaluation_at: status === "AWAITING_EVALUATION" ? new Date().toISOString() : null,
      evaluation_reminders_sent: 0,
    })
    return status
  }
  const refuseFrozen = (task) => {
    if (["CANCELLED", "ON_HOLD"].includes(task.status)) {
      throw pgrstError("P0001", "This Group Task is cancelled or on hold, so its members can't be changed.")
    }
  }

  stubRpc("group_task_add_member", (args) => {
    const task = taskOf(args.p_group_task_id)
    if (!task) throw pgrstError("P0002", "This Group Task no longer exists, or you can no longer open it.")
    refuseFrozen(task)
    if (["HR_PENDING", "HR_VERIFIED"].includes(task.status) && args.p_seen_status && args.p_seen_status !== task.status) {
      throw pgrstError("P0001", "This Group Task was rated or verified while you had it open. Look at it again before you add someone.")
    }
    if (membersOf(task.id).some((m) => m.employee_id === args.p_employee_id)) {
      throw pgrstError("P0001", "This person is already on the Group Task.")
    }
    const member = insertRow("committee_task_members", {
      committee_task_id: task.id,
      employee_id: args.p_employee_id,
      task_description: args.p_task_description ?? "",
      checklist: args.p_checklist ?? null,
      role: args.p_role ?? null,
      custom_role: args.p_custom_role ?? null,
      status: "PENDING",
    })
    const reopened = ["AWAITING_EVALUATION", "HR_PENDING", "HR_VERIFIED"].includes(task.status)
    if (reopened) {
      move(task, "ACTIVE")
      updateRow("committee_tasks", task, { hr_remarks: null })
    }
    return { member_id: member.id, reopened }
  })

  stubRpc("group_task_set_member_status", ({ p_member_id, p_status }) => {
    const member = rowsOf("committee_task_members").find((m) => m.id === p_member_id)
    const task = member && taskOf(member.committee_task_id)
    if (!task) throw pgrstError("P0002", "This part is no longer on the Group Task.")
    if (!["ACTIVE", "AWAITING_EVALUATION"].includes(task.status)) {
      throw pgrstError("P0001", "This Group Task is no longer open for work, so this part can't be changed.")
    }
    if (member.status === p_status) return { changed: false, moved_to: null }
    updateRow("committee_task_members", member, { status: p_status })

    let moved_to = null
    if (task.auto_evaluation) {
      if (allDone(task.id) && task.status === "ACTIVE") moved_to = move(task, "AWAITING_EVALUATION")
      else if (!allDone(task.id) && task.status === "AWAITING_EVALUATION" && p_status === "PENDING") moved_to = move(task, "ACTIVE")
    }
    return { changed: true, moved_to }
  })

  stubRpc("group_task_remove_member", ({ p_group_task_id, p_member_id }) => {
    const task = taskOf(p_group_task_id)
    if (task) refuseFrozen(task)
    const member = membersOf(p_group_task_id).find((m) => m.id === p_member_id)
    if (!member) {
      throw pgrstError("P0001", "This member wasn't removed. They may already be off the task, or you don't have permission to remove them.")
    }
    deleteRows("committee_task_members", [member])
    const waits = task?.auto_evaluation && task.status === "ACTIVE" && allDone(task.id)
    return { moved_to: waits ? move(task, "AWAITING_EVALUATION") : null }
  })
}
