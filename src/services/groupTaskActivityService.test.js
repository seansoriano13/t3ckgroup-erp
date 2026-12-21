import { beforeEach, describe, expect, it, vi } from "vitest"
import { notificationService } from "@/services/notificationService"
import { groupTaskActivityService } from "./groupTaskActivityService"
import { makeGroupTask, makeEmployee, makeHead, makeHrEmployee } from "@/test/factories"
import { insertRow } from "@/test/db/store"
import { chatCursor } from "@/lib/chatCursor"

/**
 * The group equivalent of the task timeline. It feeds the same super-admin
 * activity screen, so it has to produce the same shape and honour the same
 * filters.
 */
describe("groupTaskActivityService", () => {
  let author
  let task

  beforeEach(() => {
    author = makeEmployee({ name: "Alice Santos" })
    task = makeGroupTask({ title: "Year-end inventory", created_by: makeHead().id })
  })

  it("adds a comment attributed to its author", async () => {
    await groupTaskActivityService.addComment(task.id, author.id, "Aisle A is counted")

    const [entry] = await groupTaskActivityService.getActivityForTask(task.id)
    expect(entry).toMatchObject({
      type: "COMMENT",
      content: "Aisle A is counted",
      authorName: "Alice Santos",
    })
  })

  it("notifies only the people still named in the message", async () => {
    const kept = makeEmployee({ name: "Bea Santos" })
    const dropped = makeEmployee({ name: "Carl Diaz" })
    const spy = vi.spyOn(notificationService, "createNotification").mockResolvedValue(null)

    await groupTaskActivityService.addComment(task.id, author.id, "@Bea Santos please check", {
      mentions: [{ id: kept.id, name: "Bea Santos" }, { id: dropped.id, name: "Carl Diaz" }],
    })

    const told = spy.mock.calls.map(([n]) => n.recipient_id)
    expect(told).toContain(kept.id)
    expect(told).not.toContain(dropped.id)
  })

  it("accepts a comment that is only an attachment", async () => {
    await groupTaskActivityService.addComment(task.id, author.id, "", {
      attachments: [{ url: "https://res.cloudinary.test/count.pdf" }],
    })

    expect(await groupTaskActivityService.getActivityForTask(task.id)).toHaveLength(1)
  })

  it("refuses a comment with neither text nor attachment", async () => {
    expect(await groupTaskActivityService.addComment(task.id, author.id, "  ")).toBeNull()
  })

  it("does nothing without a task or an author", async () => {
    expect(await groupTaskActivityService.addComment(null, author.id, "Hi")).toBeNull()
    expect(await groupTaskActivityService.addComment(task.id, null, "Hi")).toBeNull()
  })

  it("records an unattributed system entry", async () => {
    await groupTaskActivityService.addSystemEvent(task.id, "Group task created", {
      event: "CREATED",
    })

    const [entry] = await groupTaskActivityService.getActivityForTask(task.id)
    expect(entry).toMatchObject({ type: "SYSTEM", authorId: null })
  })

  it("records an approval and an HR note against their authors", async () => {
    const head = makeHead({ name: "Head Ito" })
    const hr = makeHrEmployee({ name: "HR Officer" })

    await groupTaskActivityService.addApprovalEntry(task.id, head.id, "Members graded")
    await groupTaskActivityService.addHrEntry(task.id, hr.id, "Counts verified")

    const timeline = await groupTaskActivityService.getActivityForTask(task.id)
    expect(timeline.map((e) => [e.type, e.authorName])).toEqual([
      ["APPROVAL", "Head Ito"],
      ["HR_NOTE", "HR Officer"],
    ])
  })

  it("returns an empty timeline for no task", async () => {
    expect(await groupTaskActivityService.getActivityForTask(null)).toEqual([])
  })

  describe("the cross-task feed", () => {
    it("joins each entry to its group task", async () => {
      await groupTaskActivityService.addComment(task.id, author.id, "Aisle A is counted")

      const [entry] = await groupTaskActivityService.getRecentGroupActivity()

      expect(entry).toMatchObject({
        taskId: task.id,
        taskDescription: "Year-end inventory",
        authorName: "Alice Santos",
      })
    })

    it("returns the newest entry first", async () => {
      await groupTaskActivityService.addComment(task.id, author.id, "First")
      await groupTaskActivityService.addComment(task.id, author.id, "Second")

      const feed = await groupTaskActivityService.getRecentGroupActivity()

      expect(feed.map((e) => e.content)).toEqual(["Second", "First"])
    })

    it("filters by entry type and by author", async () => {
      await groupTaskActivityService.addComment(task.id, author.id, "A comment")
      await groupTaskActivityService.addSystemEvent(task.id, "A system event")

      const comments = await groupTaskActivityService.getRecentGroupActivity({
        type: "COMMENT",
      })
      const systemOnly = await groupTaskActivityService.getRecentGroupActivity({
        authorId: "SYSTEM",
      })

      expect(comments.map((e) => e.content)).toEqual(["A comment"])
      expect(systemOnly.map((e) => e.content)).toEqual(["A system event"])
    })

    describe("task filters narrow the rows", () => {
      let jade
      let heldTask
      let jadeTask

      beforeEach(async () => {
        jade = makeEmployee({ name: "Jade", department: "SALES", sub_department: "FIELD" })
        heldTask = makeGroupTask({ title: "Held one", created_by: author.id, status: "ON_HOLD" })
        jadeTask = makeGroupTask({ title: "Jade's group", created_by: jade.id, status: "ON_HOLD" })
        await groupTaskActivityService.addComment(task.id, author.id, "On active task")
        await groupTaskActivityService.addComment(heldTask.id, author.id, "On held task")
        await groupTaskActivityService.addComment(jadeTask.id, jade.id, "On Jade's task")
      })

      it("shows only rows of tasks with the chosen status, each with its subject and status", async () => {
        const rows = await groupTaskActivityService.getRecentGroupActivity({ taskStatus: "ON_HOLD" })

        expect(rows.map((e) => e.content).sort()).toEqual(["On Jade's task", "On held task"])
        expect(rows.every((e) => e.taskStatus === "ON_HOLD" && e.taskDescription)).toBe(true)
      })

      it("shows only rows of tasks created by the chosen owner", async () => {
        const rows = await groupTaskActivityService.getRecentGroupActivity({ employeeId: jade.id })

        expect(rows.map((e) => e.content)).toEqual(["On Jade's task"])
        expect(rows[0].taskDescription).toBe("Jade's group")
      })

      it("shows only rows of tasks whose creator is in the department and sub-department", async () => {
        const dept = await groupTaskActivityService.getRecentGroupActivity({ dept: "SALES" })
        const sub = await groupTaskActivityService.getRecentGroupActivity({ dept: "SALES", subDept: "OFFICE" })

        expect(dept.map((e) => e.content)).toEqual(["On Jade's task"])
        expect(sub).toEqual([])
      })

      it("applies two filters together", async () => {
        const rows = await groupTaskActivityService.getRecentGroupActivity({
          taskStatus: "ON_HOLD",
          employeeId: author.id,
        })

        expect(rows.map((e) => e.content)).toEqual(["On held task"])
      })
    })

    it("searches entry text", async () => {
      await groupTaskActivityService.addComment(task.id, author.id, "Escalated to purchasing")
      await groupTaskActivityService.addComment(task.id, author.id, "Nothing to report")

      const found = await groupTaskActivityService.getRecentGroupActivity({
        search: "escalated",
      })

      expect(found.map((e) => e.content)).toEqual(["Escalated to purchasing"])
    })

    describe.each([",", "(", ")", "a,b", '"', "*", "\\", "50%", "a_b"])(
      "searching for %s",
      (text) => {
        it("finds the entry that has it, in its content or its group task", async () => {
          const other = makeGroupTask({ title: `Group ${text} here`, created_by: makeHead().id })
          await groupTaskActivityService.addComment(task.id, author.id, `Note ${text} here`)
          await groupTaskActivityService.addComment(other.id, author.id, "Plain")
          await groupTaskActivityService.addComment(task.id, author.id, "Nothing special")

          const found = await groupTaskActivityService.getRecentGroupActivity({ search: text })

          expect(found.map((e) => e.content).sort()).toEqual([`Note ${text} here`, "Plain"])
        })

        it("gives no rows, not an error, when nothing has it", async () => {
          await groupTaskActivityService.addComment(task.id, author.id, "Nothing special")

          const found = await groupTaskActivityService.getRecentGroupActivity({ search: text })

          expect(found).toEqual([])
        })
      },
    )

    it("searches a star as a star, not as a wildcard", async () => {
      await groupTaskActivityService.addComment(task.id, author.id, "plain words")

      expect(await groupTaskActivityService.getRecentGroupActivity({ search: "*" })).toEqual([])
    })
  })
})

describe("groupTaskActivityService.getCommentsPage", () => {
  // Messages posted in the same instant share a time. When a page of 30 ends
  // between two of them, "load older" used to ask only for older times and the
  // rest of that instant never showed.
  it("keeps every comment when a page ends between two with the same time", async () => {
    const author = makeEmployee()
    const task = makeGroupTask({ created_by: author.id })
    const at = (n) => new Date(Date.UTC(2026, 0, 1, 8, 0, n)).toISOString()
    for (let n = 1; n <= 32; n += 1) {
      insertRow("committee_task_activity", {
        task_id: task.id,
        author_id: author.id,
        type: "COMMENT",
        content: `Comment ${n}`,
        // Comments 2, 3 and 4 were posted in the same instant.
        created_at: at(n >= 2 && n <= 4 ? 2 : n),
      })
    }

    const newest = await groupTaskActivityService.getCommentsPage(task.id, { limit: 30 })
    expect(newest).toHaveLength(30)
    const older = await groupTaskActivityService.getCommentsPage(task.id, {
      limit: 30,
      before: chatCursor(newest[0]),
    })

    const seen = new Set([...older, ...newest].map((c) => c.content))
    expect(seen.size).toBe(32)
  })
})
