import { beforeEach, describe, expect, it } from "vitest"
import { groupTaskService } from "./groupTaskService"
import { db } from "@/test/db/store"
import { waitForNetworkIdle } from "@/test/network"
import { makeEmployee, makeHead, makeHrEmployee, makeOpportunity, makeStageVisit, makeSuperAdmin } from "@/test/factories"
import { stubEdgeFunction, stubRpc } from "@/test/msw/server"
import { stubGroupTaskRateRpc } from "@/test/stubs/groupTaskRateRpc"

/**
 * A group task is one piece of work split across several people, each with
 * their own assignment and grade. It completes itself once every member is
 * done, and only the people involved should be able to see or move it.
 */
describe("groupTaskService", () => {
  let creator
  let alice
  let bob

  beforeEach(() => {
    creator = makeHead({ name: "Head Ito", department: "OPS" })
    alice = makeEmployee({ name: "Alice Santos" })
    bob = makeEmployee({ name: "Bob Cruz" })
  })

  const createTask = (overrides = {}) =>
    groupTaskService.createGroupTask({
      title: "Year-end inventory",
      description: "Count everything in the warehouse",
      dueDate: "2026-04-30",
      createdBy: creator.id,
      members: [
        { employeeId: alice.id, taskDescription: "Count aisle A" },
        { employeeId: bob.id, taskDescription: "Count aisle B" },
      ],
      ...overrides,
    })

  const membersOf = async (taskId) => {
    const task = await groupTaskService.getGroupTaskById(taskId)
    return task.members
  }

  describe("creating", () => {
    it("creates the task with an assignment for every member", async () => {
      const task = await createTask()

      const members = await membersOf(task.id)
      expect(members.map((m) => m.task_description).sort()).toEqual([
        "Count aisle A",
        "Count aisle B",
      ])
      expect(members.every((m) => m.status === "PENDING")).toBe(true)
    })

    it("keeps the creator as the evaluator when nobody else is chosen", async () => {
      const task = await createTask({ evaluatorId: creator.id })

      expect(task.evaluator_id).toBeNull()
    })

    it("records another person as the evaluator", async () => {
      const task = await createTask({ evaluatorId: bob.id })

      expect(task.evaluator_id).toBe(bob.id)
    })

    it("refuses a group task with nobody on it", async () => {
      await expect(createTask({ members: [] })).rejects.toThrow(
        "Add at least one member to the group task",
      )
      expect(db.rows("committee_tasks")).toEqual([])
    })

    it("tells each member what they were assigned", async () => {
      // GROUP_ASSIGNED is one of the four types #168 pushes to a closed tab,
      // so it is created by the send-push edge function rather than inserted
      // directly — see notificationService.createNotification.
      const pushed = []
      stubEdgeFunction("send-push", (body) => {
        pushed.push(body)
        return { success: true }
      })

      await createTask()
      await waitForNetworkIdle()

      expect(pushed.map((n) => n.recipient_id).sort()).toEqual([alice.id, bob.id].sort())
      expect(pushed.find((n) => n.recipient_id === alice.id).message).toContain(
        "Count aisle A",
      )
    })

    it("opens the history with the creation", async () => {
      const task = await createTask()

      const history = await groupTaskService.getGroupTaskHistory(task.id)
      expect(history.map((h) => h.action)).toContain("CREATED")
    })
  })

  describe("start date and lead time", () => {
    it("keeps the start date and the lead time exactly as typed", async () => {
      const task = await createTask({ startDate: "2026-10-01", leadTime: "120 calendar days" })

      const found = await groupTaskService.getGroupTaskById(task.id)
      expect(found.start_date).toBe("2026-10-01")
      expect(found.lead_time).toBe("120 calendar days")
    })

    it("leaves both blank when they are not given", async () => {
      const found = await groupTaskService.getGroupTaskById((await createTask()).id)
      expect(found.start_date).toBeNull()
      expect(found.lead_time).toBeNull()
    })

    it("takes a lead time that is not a number of days", async () => {
      // An extension is recorded as a note — "Extended" — and the Due Date is
      // moved by hand; nothing computes a date from the lead time.
      const task = await createTask({ startDate: "2026-10-01", leadTime: "120 calendar days" })

      await groupTaskService.updateGroupTask(
        task.id,
        { title: "Year-end inventory", description: "", dueDate: "2026-12-31", startDate: "2026-10-01", leadTime: "Extended" },
        creator.id,
      )

      const found = await groupTaskService.getGroupTaskById(task.id)
      expect(found.lead_time).toBe("Extended")
      expect(found.start_date).toBe("2026-10-01")
    })

    it("keeps them when an edit doesn't mention them", async () => {
      const task = await createTask({ startDate: "2026-10-01", leadTime: "120 calendar days" })

      await groupTaskService.updateGroupTask(task.id, { title: "Renamed" }, creator.id)

      const found = await groupTaskService.getGroupTaskById(task.id)
      expect(found.title).toBe("Renamed")
      expect(found.start_date).toBe("2026-10-01")
      expect(found.lead_time).toBe("120 calendar days")
    })

    it("stores a blank lead time as unset", async () => {
      const found = await groupTaskService.getGroupTaskById(
        (await createTask({ leadTime: "   " })).id,
      )
      expect(found.lead_time).toBeNull()
    })
  })

  describe("who can see it", () => {
    it("shows a super admin every group task", async () => {
      const otherHead = makeHead({ name: "Other Head" })
      await createTask()
      await groupTaskService.createGroupTask({
        title: "Unrelated",
        createdBy: otherHead.id,
        members: [{ employeeId: otherHead.id, taskDescription: "Solo" }],
      })
      const boss = makeSuperAdmin({ name: "Boss" })

      const visible = await groupTaskService.getGroupTasks(boss.id, false, true)

      expect(visible).toHaveLength(2)
    })

    it("shows a member the task they are on", async () => {
      const task = await createTask()

      const visible = await groupTaskService.getGroupTasks(alice.id, false, false)

      expect(visible.map((t) => t.id)).toEqual([task.id])
    })

    it("hides a task from someone who is neither member nor creator", async () => {
      await createTask()
      const outsider = makeEmployee({ name: "Outsider" })

      expect(await groupTaskService.getGroupTasks(outsider.id, false, false)).toEqual([])
    })

    it("shows the creator their own task", async () => {
      const task = await createTask()

      const visible = await groupTaskService.getGroupTasks(creator.id, true, false)

      expect(visible.map((t) => t.id)).toEqual([task.id])
    })

    it("hides a cancelled task from everyone", async () => {
      const task = await createTask()
      await groupTaskService.cancelGroupTask(task.id, creator.id)
      const boss = makeSuperAdmin({ name: "Boss" })

      expect(await groupTaskService.getGroupTasks(boss.id, false, true)).toEqual([])
    })
  })

  describe("members marking their work done", () => {
    it("lets a member update their own assignment", async () => {
      const task = await createTask()
      const [aliceAssignment] = (await membersOf(task.id)).filter(
        (m) => m.employee_id === alice.id,
      )

      await groupTaskService.updateMemberStatus(aliceAssignment.id, "DONE", alice.id)

      const updated = (await membersOf(task.id)).find((m) => m.employee_id === alice.id)
      expect(updated.status).toBe("DONE")
    })

    it("lets the creator update a member's assignment", async () => {
      const task = await createTask()
      const [aliceAssignment] = (await membersOf(task.id)).filter(
        (m) => m.employee_id === alice.id,
      )

      await expect(
        groupTaskService.updateMemberStatus(aliceAssignment.id, "DONE", creator.id),
      ).resolves.toBe(true)
    })

    it("refuses a member who is trying to move somebody else's assignment", async () => {
      const task = await createTask()
      const [aliceAssignment] = (await membersOf(task.id)).filter(
        (m) => m.employee_id === alice.id,
      )

      await expect(
        groupTaskService.updateMemberStatus(aliceAssignment.id, "DONE", bob.id),
      ).rejects.toThrow("Unauthorized to update this task")
    })

    it("carries an uploaded attachment back on the member, both by id and in the list", async () => {
      const task = await createTask()
      const [aliceAssignment] = (await membersOf(task.id)).filter(
        (m) => m.employee_id === alice.id,
      )
      const descriptor = {
        url: "https://res.cloudinary.com/demo/raw/upload/report.pdf",
        name: "report.pdf",
        type: "application/pdf",
        bytes: 2048,
      }

      await groupTaskService.addMemberAttachment(aliceAssignment.id, descriptor, alice.id)

      const byId = (await membersOf(task.id)).find((m) => m.employee_id === alice.id)
      expect(byId.attachments).toEqual([descriptor])

      const [visible] = await groupTaskService.getGroupTasks(alice.id, false, false)
      const inList = visible.members.find((m) => m.employee_id === alice.id)
      expect(inList.attachments).toEqual([descriptor])
    })

    it("leaves the task active while anyone is still pending", async () => {
      const task = await createTask()
      const [aliceAssignment] = (await membersOf(task.id)).filter(
        (m) => m.employee_id === alice.id,
      )

      await groupTaskService.updateMemberStatus(aliceAssignment.id, "DONE", alice.id)

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")
    })

    it("tells the creator when a member finishes", async () => {
      const dana = makeEmployee({ name: "Dana Lim" })
      const task = await createTask({ evaluatorId: dana.id })
      await waitForNetworkIdle()
      const before = db.rows("notifications").length
      const [aliceAssignment] = (await membersOf(task.id)).filter(
        (m) => m.employee_id === alice.id,
      )

      await groupTaskService.updateMemberStatus(aliceAssignment.id, "DONE", alice.id)
      await waitForNetworkIdle()

      const added = db.rows("notifications").slice(before)
      expect(added.map((n) => n.recipient_id)).toEqual([creator.id])
      expect(added[0].type).toBe("GROUP_MEMBER_DONE")
    })

    it("does not notify the creator about their own update", async () => {
      const task = await createTask({
        members: [{ employeeId: creator.id, taskDescription: "Do it myself" }],
      })
      await waitForNetworkIdle()
      const before = db.rows("notifications").length
      const [assignment] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(assignment.id, "DONE", creator.id)
      await waitForNetworkIdle()

      expect(db.rows("notifications")).toHaveLength(before)
    })
  })

  describe("awaiting evaluation", () => {
    let dana

    beforeEach(() => {
      dana = makeEmployee({ name: "Dana Lim" })
    })

    const finishAll = async (taskId) => {
      for (const member of await membersOf(taskId)) {
        await groupTaskService.updateMemberStatus(member.id, "DONE", member.employee_id)
      }
    }

    const notificationsFor = (personId, type) =>
      db.rows("notifications").filter((n) => n.recipient_id === personId && n.type === type)

    it("waits for the evaluator on its own once the last member is done", async () => {
      const task = await createTask()

      await finishAll(task.id)

      const waiting = await groupTaskService.getGroupTaskById(task.id)
      expect(waiting.status).toBe("AWAITING_EVALUATION")
      expect(waiting.awaiting_evaluation_at).toBeTruthy()
      expect(waiting.evaluation_reminders_sent).toBe(0)
    })

    it("stays active while anyone is still pending", async () => {
      const task = await createTask()
      const [first] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")
    })

    it("goes back to active when a member takes their done back", async () => {
      const task = await createTask()
      await finishAll(task.id)
      const [first] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(first.id, "PENDING", first.employee_id)

      const reopened = await groupTaskService.getGroupTaskById(task.id)
      expect(reopened.status).toBe("ACTIVE")
      expect(reopened.awaiting_evaluation_at).toBeNull()
    })

    it("keeps the rating when a member takes their part back just after it", async () => {
      const task = await createTask()
      await finishAll(task.id)
      const members = await membersOf(task.id)
      await groupTaskService.rateMembers(task.id, members.map((m) => ({ memberId: m.id, grade: 4 })))

      await expect(
        groupTaskService.updateMemberStatus(members[0].id, "PENDING", members[0].employee_id),
      ).rejects.toThrow("no longer open for work")

      const rated = await groupTaskService.getGroupTaskById(task.id)
      expect(rated.status).toBe("HR_PENDING")
      expect(rated.members.every((m) => m.status === "DONE")).toBe(true)
    })

    it("records a second press of done once", async () => {
      const task = await createTask()
      const [first] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)
      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)
      await waitForNetworkIdle()

      expect(db.rows("committee_task_logs").filter((l) => l.action === "MEMBER_DONE")).toHaveLength(1)
    })

    it("treats a Super Admin's part like anyone else's", async () => {
      const boss = makeSuperAdmin({ name: "Sam Boss" })
      const task = await createTask({ members: [{ employeeId: boss.id, taskDescription: "Sign the count" }] })
      const [part] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(part.id, "DONE", boss.id)

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("AWAITING_EVALUATION")
    })

    it("does not move a task that was created before this flow existed", async () => {
      const task = await createTask()
      db.internal.rowsOf("committee_tasks").find((t) => t.id === task.id).auto_evaluation = false

      await finishAll(task.id)

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")
    })

    it("tells the evaluator nothing after each member; the approval engine tells them when it is ready (#1529)", async () => {
      const task = await createTask({ evaluatorId: dana.id })
      await waitForNetworkIdle()
      const [first, second] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)
      await waitForNetworkIdle()
      expect(notificationsFor(dana.id, "GROUP_MEMBER_DONE")).toEqual([])
      expect(notificationsFor(dana.id, "GROUP_TASK_AWAITING_EVALUATION")).toEqual([])

      await groupTaskService.updateMemberStatus(second.id, "DONE", second.employee_id)
      await waitForNetworkIdle()
      expect(notificationsFor(dana.id, "GROUP_MEMBER_DONE")).toEqual([])
      expect(notificationsFor(dana.id, "GROUP_TASK_AWAITING_EVALUATION")).toEqual([])
    })

    it("tells a creator who is also the evaluator nothing after each member", async () => {
      const task = await createTask()
      await waitForNetworkIdle()
      const [first, second] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)
      await waitForNetworkIdle()
      expect(db.rows("notifications").filter((n) => n.recipient_id === creator.id && n.type === "GROUP_MEMBER_DONE")).toEqual([])

      await groupTaskService.updateMemberStatus(second.id, "DONE", second.employee_id)
      await waitForNetworkIdle()
      expect(notificationsFor(creator.id, "GROUP_MEMBER_DONE")).toEqual([])
    })

    it("still tells the creator and evaluator about every member on an older task", async () => {
      const task = await createTask({ evaluatorId: dana.id })
      db.internal.rowsOf("committee_tasks").find((t) => t.id === task.id).auto_evaluation = false
      await waitForNetworkIdle()
      const [first] = await membersOf(task.id)

      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)
      await waitForNetworkIdle()

      expect(notificationsFor(dana.id, "GROUP_MEMBER_DONE")).toHaveLength(1)
      expect(notificationsFor(creator.id, "GROUP_MEMBER_DONE")).toHaveLength(1)
    })

    it("lets the creator send an unfinished task to evaluation by hand", async () => {
      const task = await createTask({ evaluatorId: dana.id })
      await waitForNetworkIdle()

      await groupTaskService.sendToEvaluation(task.id, creator.id)
      await waitForNetworkIdle()

      const waiting = await groupTaskService.getGroupTaskById(task.id)
      expect(waiting.status).toBe("AWAITING_EVALUATION")
    })

    it("stays with the evaluator when another member finishes, or is removed, after it was sent by hand", async () => {
      const task = await createTask()
      const [first, second] = await membersOf(task.id)
      await groupTaskService.addMemberToTask(task.id, { employeeId: dana.id, taskDescription: "Count aisle C" }, creator.id)
      await groupTaskService.sendToEvaluation(task.id, creator.id)

      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("AWAITING_EVALUATION")
      await groupTaskService.removeMemberFromTask(second.id, task.id, creator.id)
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("AWAITING_EVALUATION")

      // Taking a finished part back still reopens it.
      await groupTaskService.updateMemberStatus(first.id, "PENDING", first.employee_id)
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")
    })

    it("refuses to send a task that is not active", async () => {
      const task = await createTask()
      await finishAll(task.id)

      await expect(groupTaskService.sendToEvaluation(task.id, creator.id)).rejects.toThrow(
        "Only an active group task can be sent to evaluation.",
      )
    })

    it("can be rated while it waits, and then goes to HR", async () => {
      const task = await createTask()
      await finishAll(task.id)
      const members = await membersOf(task.id)

      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 90, gradeRemarks: "Good" })),
        creator.id,
      )

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("HR_PENDING")
    })

    it("waits again when HR sends it back and the members finish again", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      const task = await createTask()
      await finishAll(task.id)
      const members = await membersOf(task.id)
      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 90, gradeRemarks: "Good" })),
        creator.id,
      )
      await groupTaskService.rejectGroupTask(task.id, hr.id, "Recount aisle B")
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")

      await finishAll(task.id)

      const again = await groupTaskService.getGroupTaskById(task.id)
      expect(again.status).toBe("AWAITING_EVALUATION")
      expect(again.hr_remarks).toBe("Recount aisle B")
    })

    it("waits once the remaining member is removed and everyone left is done", async () => {
      const task = await createTask()
      const [first, second] = await membersOf(task.id)
      await groupTaskService.updateMemberStatus(first.id, "DONE", first.employee_id)

      await groupTaskService.removeMemberFromTask(second.id, task.id, creator.id)

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("AWAITING_EVALUATION")
    })
  })

  describe("grading members", () => {
    it("records a grade and remarks against each member", async () => {
      const task = await createTask()
      const members = await membersOf(task.id)

      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 4, gradeRemarks: "Thorough" })),
        creator.id,
      )

      const rated = await membersOf(task.id)
      expect(rated.every((m) => m.grade === 4 && m.grade_remarks === "Thorough")).toBe(true)
      expect(rated.every((m) => m.rated_by === creator.id && m.rated_at)).toBe(true)
    })

    it("saves the grades when the evaluator is a plain employee, not a manager", async () => {
      const task = await createTask({ evaluatorId: bob.id })
      const members = await membersOf(task.id)
      stubGroupTaskRateRpc({ actorId: bob.id })

      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 5, gradeRemarks: "Well done" })),
        bob.id,
      )

      const rated = await membersOf(task.id)
      expect(rated.every((m) => m.grade === 5 && m.rated_by === bob.id)).toBe(true)
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("HR_PENDING")
    })

    it("hands the task to HR once everyone is graded", async () => {
      const task = await createTask()
      const members = await membersOf(task.id)

      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 3 })),
        creator.id,
      )

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("HR_PENDING")
    })

    it("clears an earlier HR rejection when the task is graded again", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      const task = await createTask()
      const members = await membersOf(task.id)
      await groupTaskService.rateMembers(task.id, members.map((m) => ({ memberId: m.id, grade: 3 })), creator.id)
      await groupTaskService.rejectGroupTask(task.id, hr.id, "Recount aisle B")

      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 4 })),
        creator.id,
      )

      expect((await groupTaskService.getGroupTaskById(task.id)).hr_remarks).toBeNull()
    })
  })

  describe("HR verification", () => {
    it("marks the task verified", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      const task = await createTask()
      await groupTaskService.sendToEvaluation(task.id, creator.id)
      // HR answers once the Evaluator rated (#1529).
      await groupTaskService.rateMembers(task.id, (await membersOf(task.id)).map((m) => ({ memberId: m.id, grade: 4 })), creator.id)

      await groupTaskService.verifyGroupTask(task.id, hr.id, "Checked the counts")

      const verified = await groupTaskService.getGroupTaskById(task.id)
      expect(verified.hr_verified).toBe(true)
      expect(verified.hr_verified_by).toBe(hr.id)
    })

    it("sends the task back to the members when HR rejects it", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      const task = await createTask()
      const members = await membersOf(task.id)
      for (const member of members) {
        await groupTaskService.updateMemberStatus(member.id, "DONE", member.employee_id)
      }
      await groupTaskService.rateMembers(task.id, members.map((m) => ({ memberId: m.id, grade: 4 })), creator.id)

      await groupTaskService.rejectGroupTask(task.id, hr.id, "Recount aisle B")

      const rejected = await groupTaskService.getGroupTaskById(task.id)
      expect(rejected.hr_verified).toBe(false)
      expect(rejected.hr_remarks).toBe("Recount aisle B")
    })
  })

  describe("adding a member after the task was already closed out", () => {
    it("reopens a task that was waiting for evaluation so the new member's work can be done", async () => {
      const task = await createTask()
      await groupTaskService.sendToEvaluation(task.id, creator.id)

      const carol = makeEmployee({ name: "Carol Reyes" })
      await groupTaskService.addMemberToTask(
        task.id,
        { employeeId: carol.id, taskDescription: "Count aisle C" },
        creator.id,
      )

      const reopened = await groupTaskService.getGroupTaskById(task.id)
      expect(reopened.status).toBe("ACTIVE")
    })

    it("reopens a task that was already sent to HR", async () => {
      const task = await createTask()
      const members = await membersOf(task.id)
      for (const member of members) {
        await groupTaskService.updateMemberStatus(member.id, "DONE", member.employee_id)
      }
      await groupTaskService.rateMembers(
        task.id,
        members.map((m) => ({ memberId: m.id, grade: 90, gradeRemarks: "Good" })),
        creator.id,
      )
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("HR_PENDING")

      const carol = makeEmployee({ name: "Carol Reyes" })
      await groupTaskService.addMemberToTask(
        task.id,
        { employeeId: carol.id, taskDescription: "Count aisle C" },
        creator.id,
      )

      const reopened = await groupTaskService.getGroupTaskById(task.id)
      expect(reopened.status).toBe("ACTIVE")
    })

    it("refuses someone who is already on the task, and changes nothing (two people adding at once)", async () => {
      const task = await createTask()
      await groupTaskService.sendToEvaluation(task.id, creator.id)
      await waitForNetworkIdle()

      await expect(
        groupTaskService.addMemberToTask(task.id, { employeeId: alice.id, taskDescription: "Count aisle C" }, creator.id),
      ).rejects.toThrow("already on the Group Task")
      await waitForNetworkIdle()

      const same = await groupTaskService.getGroupTaskById(task.id)
      expect(same.members).toHaveLength(2)
      expect(same.status).toBe("AWAITING_EVALUATION")
      expect(db.rows("committee_task_logs").filter((l) => l.action === "MEMBER_ADDED")).toEqual([])
    })

    it("does not undo an HR verification that landed after the screen was read", async () => {
      const task = await createTask()
      const row = db.internal.rowsOf("committee_tasks").find((t) => t.id === task.id)
      row.status = "HR_VERIFIED"
      const carol = makeEmployee({ name: "Carol Reyes" })
      const add = (seenStatus) =>
        groupTaskService.addMemberToTask(task.id, { employeeId: carol.id, taskDescription: "Count aisle C", seenStatus }, creator.id)

      await expect(add("AWAITING_EVALUATION")).rejects.toThrow("rated or verified while you had it open")
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("HR_VERIFIED")

      // Someone who sees it is verified may still reopen it for one more person.
      await add("HR_VERIFIED")
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")
    })

    it("adds nobody to a task that was cancelled meanwhile", async () => {
      const task = await createTask()
      await groupTaskService.cancelGroupTask(task.id, creator.id)
      const carol = makeEmployee({ name: "Carol Reyes" })

      await expect(
        groupTaskService.addMemberToTask(task.id, { employeeId: carol.id, taskDescription: "Count aisle C" }, creator.id),
      ).rejects.toThrow("cancelled or on hold")
      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("CANCELLED")
    })

    it("leaves an already-active task's status alone", async () => {
      const task = await createTask()

      const carol = makeEmployee({ name: "Carol Reyes" })
      await groupTaskService.addMemberToTask(
        task.id,
        { employeeId: carol.id, taskDescription: "Count aisle C" },
        creator.id,
      )

      expect((await groupTaskService.getGroupTaskById(task.id)).status).toBe("ACTIVE")
    })
  })

  describe("checklist item due dates", () => {
    it("keeps an item's due date and remarks when the task is created", async () => {
      const task = await createTask({
        members: [
          {
            employeeId: alice.id,
            checklist: [{ text: "Shelf 1", checked: false, dueDate: "2026-04-20", remarks: "Bring tags" }],
          },
        ],
      })
      const [m] = await membersOf(task.id)
      expect(m.checklist).toEqual([
        { text: "Shelf 1", checked: false, dueDate: "2026-04-20", remarks: "Bring tags" },
      ])
    })

    it("accepts an item due on the task's Due Date", async () => {
      await expect(
        createTask({
          members: [{ employeeId: alice.id, checklist: [{ text: "A", dueDate: "2026-04-30" }] }],
        }),
      ).resolves.toBeTruthy()
    })

    it("refuses an item due after the task's Due Date on create", async () => {
      await expect(
        createTask({
          members: [{ employeeId: alice.id, checklist: [{ text: "A", dueDate: "2026-05-01" }] }],
        }),
      ).rejects.toThrow(/due after the task's Due Date/)
    })

    it("refuses a late item when adding a member or editing an assignment", async () => {
      const task = await createTask()
      const [assignment] = await membersOf(task.id)
      const late = [{ text: "A", checked: false, dueDate: "2026-06-01" }]

      await expect(
        groupTaskService.addMemberToTask(task.id, { employeeId: makeEmployee().id, checklist: late }, creator.id),
      ).rejects.toThrow(/due after/)
      await expect(
        groupTaskService.updateMemberAssignment(assignment.id, task.id, { checklist: late }, creator.id),
      ).rejects.toThrow(/due after/)
    })

    it("still opens old checklists without dates", async () => {
      const task = await createTask({
        members: [{ employeeId: alice.id, checklist: [{ text: "Old", checked: true }] }],
      })
      const [m] = await membersOf(task.id)
      expect(m.checklist).toEqual([{ text: "Old", checked: true }])
    })
  })

  describe("editing assignments", () => {
    it("changes what a member was asked to do", async () => {
      const task = await createTask()
      const [assignment] = await membersOf(task.id)

      await groupTaskService.updateMemberAssignment(
        assignment.id,
        task.id,
        { taskDescription: "Count aisles A and C" },
        creator.id,
      )

      const updated = (await membersOf(task.id)).find((m) => m.id === assignment.id)
      expect(updated.task_description).toBe("Count aisles A and C")
    })

    it("leaves the checklist alone when an edit does not mention it", async () => {
      const task = await createTask({
        members: [
          {
            employeeId: alice.id,
            taskDescription: "Count aisle A",
            checklist: [{ text: "Shelf 1", checked: false }],
          },
        ],
      })
      const [assignment] = await membersOf(task.id)

      await groupTaskService.updateMemberAssignment(
        assignment.id,
        task.id,
        { taskDescription: "Count aisle A twice" },
        creator.id,
      )

      const updated = (await membersOf(task.id)).find((m) => m.id === assignment.id)
      expect(updated.checklist).toEqual([{ text: "Shelf 1", checked: false }])
    })

    it("lets the assignee tick their own checklist items", async () => {
      const task = await createTask({
        members: [
          {
            employeeId: alice.id,
            taskDescription: "Count aisle A",
            checklist: [{ text: "Shelf 1", checked: false }],
          },
        ],
      })
      const [assignment] = await membersOf(task.id)

      await groupTaskService.updateMemberChecklist(
        assignment.id,
        [{ text: "Shelf 1", checked: true }],
        task.id,
        alice.id,
      )

      const updated = (await membersOf(task.id)).find((m) => m.id === assignment.id)
      expect(updated.checklist).toEqual([{ text: "Shelf 1", checked: true }])
    })

    it("refuses a checklist tick from anyone but the assignee", async () => {
      const task = await createTask()
      const [assignment] = await membersOf(task.id)

      await expect(
        groupTaskService.updateMemberChecklist(
          assignment.id,
          [{ text: "Shelf 1", checked: true }],
          task.id,
          bob.id,
        ),
      ).rejects.toThrow("Only the assigned member can update this checklist.")
    })

    it("freezes the checklist once the assignment is marked done", async () => {
      const task = await createTask({
        members: [
          {
            employeeId: alice.id,
            taskDescription: "Count aisle A",
            checklist: [{ text: "Shelf 1", checked: true }],
          },
        ],
      })
      const [assignment] = await membersOf(task.id)
      await groupTaskService.updateMemberStatus(assignment.id, "DONE", alice.id)
      await waitForNetworkIdle()

      // Grading keys off DONE, so the evidence must stop moving at that point.
      await expect(
        groupTaskService.updateMemberChecklist(
          assignment.id,
          [{ text: "Shelf 1", checked: false }],
          task.id,
          alice.id,
        ),
      ).rejects.toThrow("already marked done")
    })

    it("removes a member from the task", async () => {
      const task = await createTask()
      const [assignment] = await membersOf(task.id)

      await groupTaskService.removeMemberFromTask(assignment.id, task.id, creator.id)

      expect(await membersOf(task.id)).toHaveLength(1)
    })

    it("refuses, and logs nothing, when no member was actually removed", async () => {
      // RLS refuses a delete by matching zero rows rather than erroring; a
      // member someone already removed matches zero rows the same way. Either
      // way the member is not gone because of this call, so it must not say so.
      const task = await createTask()
      const [assignment] = await membersOf(task.id)
      await groupTaskService.removeMemberFromTask(assignment.id, task.id, creator.id)
      await waitForNetworkIdle()
      const removalsLogged = () =>
        db.rows("committee_task_logs").filter((l) => l.action === "MEMBER_REMOVED").length

      await expect(
        groupTaskService.removeMemberFromTask(assignment.id, task.id, creator.id),
      ).rejects.toThrow("This member wasn't removed")
      await waitForNetworkIdle()

      expect(removalsLogged()).toBe(1)
    })
  })

  describe("changing who evaluates", () => {
    // The function's own rules (who may, the history line, the notice) are proven in the policy tier.
    const calls = []
    beforeEach(() => {
      calls.length = 0
      stubRpc("group_task_change_evaluator", (args) => {
        calls.push(args)
        return args.p_group_task_id
      })
    })

    it("sets the evaluator on a task that never had one", async () => {
      const task = await createTask()

      await groupTaskService.changeEvaluator(task.id, bob.id, creator.id)

      expect(calls).toEqual([{ p_group_task_id: task.id, p_evaluator_id: bob.id }])
    })

    it("refuses to clear the evaluator", async () => {
      const task = await createTask()

      await expect(groupTaskService.changeEvaluator(task.id, null, creator.id)).rejects.toThrow(
        "Pick who will evaluate this group task.",
      )
    })

    it("leaves a task alone when the chosen evaluator already rates it", async () => {
      const task = await createTask()

      await groupTaskService.changeEvaluator(task.id, creator.id, creator.id)

      expect(calls).toEqual([])
    })

    it("calls the new evaluator into the SOR a task belongs to", async () => {
      const opportunity = makeOpportunity()
      const visit = makeStageVisit({ opportunity_id: opportunity.id })
      const task = await createTask({ opportunityId: opportunity.id, stageVisitId: visit.id })

      await groupTaskService.changeEvaluator(task.id, bob.id, creator.id)

      const windows = db.internal
        .rowsOf("sor_stage_participants")
        .filter((w) => w.opportunity_id === opportunity.id)
      expect(windows.map((w) => w.employee_id)).toEqual([bob.id])
    })

    it("opens no SOR window for a task outside any SOR", async () => {
      const task = await createTask()

      await groupTaskService.changeEvaluator(task.id, bob.id, creator.id)

      expect(db.internal.rowsOf("sor_stage_participants")).toEqual([])
    })
  })
})
