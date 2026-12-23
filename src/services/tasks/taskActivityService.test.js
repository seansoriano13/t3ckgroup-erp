import { beforeEach, describe, expect, it, vi } from "vitest"
import { notificationService } from "@/services/notificationService"
import { taskActivityService } from "./taskActivityService"
import { db } from "@/test/db/store"
import { makeCategory, makeEmployee, makeHead, makeTask } from "@/test/factories"

/**
 * The activity timeline is the record of who said and did what on a task. It
 * has to stay readable when the same action repeats: `upsertActivityEntry`
 * folds a repeated event into the existing entry instead of stacking
 * near-identical rows.
 */
describe("taskActivityService", () => {
  let author
  let head
  let task

  beforeEach(() => {
    author = makeEmployee({ name: "Ana Reyes" })
    head = makeHead({ name: "Head Ito" })
    task = makeTask({ logged_by: author.id, category_id: makeCategory().category_id })
  })

  describe("comments", () => {
    it("adds a comment attributed to its author", async () => {
      await taskActivityService.addComment(task.id, author.id, "Waiting on the supplier")

      const timeline = await taskActivityService.getActivityForTask(task.id)
      expect(timeline).toHaveLength(1)
      expect(timeline[0]).toMatchObject({
        type: "COMMENT",
        content: "Waiting on the supplier",
        authorName: "Ana Reyes",
      })
    })

    it("accepts a comment that is only an attachment", async () => {
      await taskActivityService.addComment(task.id, author.id, "", {
        attachments: [{ url: "https://res.cloudinary.test/photo.png" }],
      })

      expect(await taskActivityService.getActivityForTask(task.id)).toHaveLength(1)
    })

    it("refuses a comment with neither text nor attachment", async () => {
      expect(await taskActivityService.addComment(task.id, author.id, "   ")).toBeNull()
      expect(await taskActivityService.getActivityForTask(task.id)).toEqual([])
    })

    it("does nothing without a task or an author", async () => {
      expect(await taskActivityService.addComment(null, author.id, "Hi")).toBeNull()
      expect(await taskActivityService.addComment(task.id, null, "Hi")).toBeNull()
    })

    it("sends a mention notice whose preview stays valid text when an emoji sits at the cut", async () => {
      const bea = makeEmployee({ name: "Bea Santos" })
      const spy = vi.spyOn(notificationService, "createNotification").mockResolvedValue(null)
      const text = `@Bea Santos ${"x".repeat(37)}😀 thanks for checking`

      await taskActivityService.addComment(task.id, author.id, text, {
        mentions: [{ id: bea.id, name: "Bea Santos" }],
      })

      const sent = spy.mock.calls.map(([n]) => n).find((n) => n.recipient_id === bea.id)
      expect(sent.message.isWellFormed()).toBe(true)
    })

    it("notifies only the people still named in the message", async () => {
      const kept = makeEmployee({ name: "Bea Santos" })
      const dropped = makeEmployee({ name: "Carl Diaz" })
      const spy = vi.spyOn(notificationService, "createNotification").mockResolvedValue(null)

      // Carl was picked from the list, then his name was deleted before sending.
      await taskActivityService.addComment(task.id, author.id, "@Bea Santos please check", {
        mentions: [{ id: kept.id, name: "Bea Santos" }, { id: dropped.id, name: "Carl Diaz" }],
      })

      const told = spy.mock.calls.map(([n]) => n.recipient_id)
      expect(told).toContain(kept.id)
      expect(told).not.toContain(dropped.id)
      const [entry] = await taskActivityService.getActivityForTask(task.id)
      expect(entry.metadata.mentions).toEqual([{ id: kept.id, name: "Bea Santos" }])
    })

    it("reads the timeline oldest first", async () => {
      await taskActivityService.addComment(task.id, author.id, "First")
      await taskActivityService.addComment(task.id, head.id, "Second")

      const timeline = await taskActivityService.getActivityForTask(task.id)

      expect(timeline.map((e) => e.content)).toEqual(["First", "Second"])
    })

    it("returns an empty timeline for no task", async () => {
      expect(await taskActivityService.getActivityForTask(null)).toEqual([])
    })
  })

  describe("system events", () => {
    it("records an unattributed system entry", async () => {
      await taskActivityService.addSystemEvent(task.id, "Task submitted for review", {
        event: "STATUS_CHANGE",
      })

      const [entry] = await taskActivityService.getActivityForTask(task.id)
      expect(entry).toMatchObject({ type: "SYSTEM", authorId: null })
      expect(entry.metadata.event).toBe("STATUS_CHANGE")
    })

    it("does nothing without a task", async () => {
      await expect(taskActivityService.addSystemEvent(null, "x")).resolves.toBeUndefined()
    })
  })

  describe("approval and HR entries", () => {
    it("records an approval against the head who made it", async () => {
      await taskActivityService.addApprovalEntry(task.id, head.id, "Approved — good work", {
        grade: 5,
      })

      const [entry] = await taskActivityService.getActivityForTask(task.id)
      expect(entry).toMatchObject({ type: "APPROVAL", authorName: "Head Ito" })
    })

    it("records an HR note", async () => {
      const hr = makeEmployee({ name: "HR Officer", accessRights: { hr: "full" } })

      await taskActivityService.addHrEntry(task.id, hr.id, "Verified against the payroll run")

      const [entry] = await taskActivityService.getActivityForTask(task.id)
      expect(entry).toMatchObject({ type: "HR_NOTE", authorName: "HR Officer" })
    })
  })

  describe("folding repeated events", () => {
    it("keeps one entry when the same event repeats inside the window", async () => {
      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "GRADE_UPDATED",
        "Head Ito updated the grade to 3.",
        { event: "GRADE_UPDATED", grade: 3 },
      )
      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "GRADE_UPDATED",
        "Head Ito updated the grade to 5.",
        { event: "GRADE_UPDATED", grade: 5 },
      )

      const timeline = await taskActivityService.getActivityForTask(task.id)
      expect(timeline).toHaveLength(1)
      expect(timeline[0].content).toBe("Head Ito updated the grade to 5.")
    })

    it("starts a new entry once the window has passed", async () => {
      // windowMs=0 means "always expired": the service compares the stored
      // entry's created_at against a fresh real-clock read on the SECOND
      // call. The fake store's created_at is a seeded counter, not a live
      // clock, so on a fast runner real time can fail to advance even 1ms
      // between the two calls — letting the counter tie or outrun the real
      // clock and wrongly fold the second call into the first. Backdating the
      // store's clock before the first call removes the race entirely: the
      // first entry's created_at is unambiguously in the past, so "now minus
      // logTime" is seconds, never a coin flip on microseconds.
      db.setClock("2020-01-01T00:00:00.000Z")

      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "GRADE_UPDATED",
        "Grade set to 3.",
        { event: "GRADE_UPDATED" },
        0,
      )
      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "GRADE_UPDATED",
        "Grade set to 5.",
        { event: "GRADE_UPDATED" },
        0,
      )

      expect(await taskActivityService.getActivityForTask(task.id)).toHaveLength(2)
    })

    it("keeps a different author's entry separate", async () => {
      const otherHead = makeHead({ name: "Other Head" })

      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "APPROVED",
        "Approved by Head Ito",
        { event: "APPROVED" },
      )
      await taskActivityService.upsertActivityEntry(
        task.id,
        otherHead.id,
        "APPROVAL",
        "APPROVED",
        "Approved by Other Head",
        { event: "APPROVED" },
      )

      expect(await taskActivityService.getActivityForTask(task.id)).toHaveLength(2)
    })

    it("keeps checklist edits by two different people as two entries", async () => {
      const otherHead = makeHead({ name: "Other Head" })

      await taskActivityService.upsertChecklistEvent(task.id, "Head Ito completed a checklist item.", {
        event: "CHECKLIST_UPDATED",
        editor_id: head.id,
      })
      await taskActivityService.upsertChecklistEvent(task.id, "Other Head unchecked a checklist item.", {
        event: "CHECKLIST_UPDATED",
        editor_id: otherHead.id,
      })

      const contents = (await taskActivityService.getActivityForTask(task.id)).map((e) => e.content)
      expect(contents).toHaveLength(2)
      expect(contents).toContain("Head Ito completed a checklist item.")
    })

    it("still folds one person's repeated checklist edits", async () => {
      await taskActivityService.upsertChecklistEvent(task.id, "first", { event: "CHECKLIST_UPDATED", editor_id: head.id })
      await taskActivityService.upsertChecklistEvent(task.id, "second", { event: "CHECKLIST_UPDATED", editor_id: head.id })

      expect(await taskActivityService.getActivityForTask(task.id)).toHaveLength(1)
    })

    it("keeps a different event separate", async () => {
      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "APPROVED",
        "Approved",
        { event: "APPROVED" },
      )
      await taskActivityService.upsertActivityEntry(
        task.id,
        head.id,
        "APPROVAL",
        "REJECTED",
        "Rejected",
        { event: "REJECTED" },
      )

      expect(await taskActivityService.getActivityForTask(task.id)).toHaveLength(2)
    })
  })

  describe("the cross-task activity feed", () => {
    it("joins each entry to its task and author", async () => {
      await taskActivityService.addComment(task.id, author.id, "Waiting on the supplier")

      const [entry] = await taskActivityService.getRecentTaskActivity()

      expect(entry).toMatchObject({
        taskId: task.id,
        taskDescription: task.task_description,
        taskStatus: "INCOMPLETE",
        authorName: "Ana Reyes",
        content: "Waiting on the supplier",
      })
    })

    it("returns the newest entry first", async () => {
      await taskActivityService.addComment(task.id, author.id, "First")
      await taskActivityService.addComment(task.id, author.id, "Second")

      const feed = await taskActivityService.getRecentTaskActivity()

      expect(feed.map((e) => e.content)).toEqual(["Second", "First"])
    })

    it("filters by entry type", async () => {
      await taskActivityService.addComment(task.id, author.id, "A comment")
      await taskActivityService.addSystemEvent(task.id, "A system event")

      const comments = await taskActivityService.getRecentTaskActivity({ type: "COMMENT" })

      expect(comments.map((e) => e.content)).toEqual(["A comment"])
    })

    it("filters to system-generated entries", async () => {
      await taskActivityService.addComment(task.id, author.id, "A comment")
      await taskActivityService.addSystemEvent(task.id, "A system event")

      const systemOnly = await taskActivityService.getRecentTaskActivity({ authorId: "SYSTEM" })

      expect(systemOnly.map((e) => e.content)).toEqual(["A system event"])
    })

    it("filters by author", async () => {
      await taskActivityService.addComment(task.id, author.id, "From Ana")
      await taskActivityService.addComment(task.id, head.id, "From the head")

      const byHead = await taskActivityService.getRecentTaskActivity({ authorId: head.id })

      expect(byHead.map((e) => e.content)).toEqual(["From the head"])
    })

    it("finds entries whose task description matches the search", async () => {
      const other = makeTask({
        logged_by: author.id,
        category_id: makeCategory().category_id,
        task_description: "Fix the projector",
      })
      await taskActivityService.addComment(task.id, author.id, "Unrelated note")
      await taskActivityService.addComment(other.id, author.id, "Also unrelated")

      const found = await taskActivityService.getRecentTaskActivity({ search: "projector" })

      expect(found.map((e) => e.taskId)).toEqual([other.id])
    })

    it("finds entries whose own content matches the search", async () => {
      await taskActivityService.addComment(task.id, author.id, "Escalated to the supplier")
      await taskActivityService.addComment(task.id, author.id, "Nothing to report")

      const found = await taskActivityService.getRecentTaskActivity({ search: "escalated" })

      expect(found.map((e) => e.content)).toEqual(["Escalated to the supplier"])
    })

    describe.each([",", "(", ")", "a,b", '"', "*", "\\", "50%", "a_b"])(
      "searching for %s",
      (text) => {
        it("finds the entry that has it, in its content or its task", async () => {
          const other = makeTask({
            logged_by: author.id,
            category_id: makeCategory().category_id,
            task_description: `Task ${text} here`,
          })
          await taskActivityService.addComment(task.id, author.id, `Note ${text} here`)
          await taskActivityService.addComment(other.id, author.id, "Plain")
          await taskActivityService.addComment(task.id, author.id, "Nothing special")

          const found = await taskActivityService.getRecentTaskActivity({ search: text })

          expect(found.map((e) => e.content).sort()).toEqual([`Note ${text} here`, "Plain"])
        })

        it("gives no rows, not an error, when nothing has it", async () => {
          await taskActivityService.addComment(task.id, author.id, "Nothing special")

          const found = await taskActivityService.getRecentTaskActivity({ search: text })

          expect(found).toEqual([])
        })
      },
    )

    it("still searches when hundreds of tasks match the word", async () => {
      // Every matching task id used to go into the address; past a couple of
      // hundred ids the server refuses it and the log never loaded.
      const categoryId = makeCategory().category_id
      for (let i = 0; i < 400; i++) {
        makeTask({
          logged_by: author.id,
          category_id: categoryId,
          task_description: `Deliver kit ${i} to Pasig`,
          created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
        })
      }
      const newest = makeTask({
        logged_by: author.id,
        category_id: categoryId,
        task_description: "Deliver the last kit to Pasig",
        created_at: "2026-12-01T00:00:00.000Z",
      })
      await taskActivityService.addComment(newest.id, author.id, "Picked up")
      await taskActivityService.addComment(task.id, author.id, "Pasig office called")
      await taskActivityService.addComment(task.id, author.id, "Nothing to report")

      const found = await taskActivityService.getRecentTaskActivity({ search: "pasig" })

      expect(found.map((e) => e.content).sort()).toEqual(["Pasig office called", "Picked up"])
    })

    it("searches a star as a star, not as a wildcard", async () => {
      await taskActivityService.addComment(task.id, author.id, "plain words")

      expect(await taskActivityService.getRecentTaskActivity({ search: "*" })).toEqual([])
    })

    it("caps the page size at 200 however large a limit is asked for", async () => {
      await taskActivityService.addComment(task.id, author.id, "One")

      await expect(
        taskActivityService.getRecentTaskActivity({ limit: 10000 }),
      ).resolves.toHaveLength(1)
    })

    describe("task filters narrow the rows", () => {
      let jade
      let doneTask
      let jadeTask

      beforeEach(async () => {
        const category = makeCategory().category_id
        jade = makeEmployee({ name: "Jade", department: "SALES", sub_department: "FIELD" })
        doneTask = makeTask({ logged_by: author.id, category_id: category, status: "COMPLETED" })
        jadeTask = makeTask({
          logged_by: jade.id,
          category_id: category,
          status: "COMPLETED",
          task_description: "Jade's job",
        })
        await taskActivityService.addComment(task.id, author.id, "On open task")
        await taskActivityService.addComment(doneTask.id, author.id, "On done task")
        await taskActivityService.addComment(jadeTask.id, jade.id, "On Jade's task")
      })

      it("shows only rows of tasks with the chosen status, each with its subject and status", async () => {
        const rows = await taskActivityService.getRecentTaskActivity({ taskStatus: "COMPLETED" })

        expect(rows.map((e) => e.content).sort()).toEqual(["On Jade's task", "On done task"])
        expect(rows.every((e) => e.taskStatus === "COMPLETED" && e.taskDescription)).toBe(true)
      })

      it("shows only rows of tasks logged by the chosen owner", async () => {
        const rows = await taskActivityService.getRecentTaskActivity({ employeeId: jade.id })

        expect(rows.map((e) => e.content)).toEqual(["On Jade's task"])
        expect(rows[0].taskDescription).toBe("Jade's job")
      })

      it("shows only rows of tasks whose creator is in the department", async () => {
        const rows = await taskActivityService.getRecentTaskActivity({ dept: "SALES" })

        expect(rows.map((e) => e.content)).toEqual(["On Jade's task"])
      })

      it("narrows by sub-department too", async () => {
        const hit = await taskActivityService.getRecentTaskActivity({ dept: "SALES", subDept: "FIELD" })
        const miss = await taskActivityService.getRecentTaskActivity({ dept: "SALES", subDept: "OFFICE" })

        expect(hit).toHaveLength(1)
        expect(miss).toEqual([])
      })

      it("returns nothing when no employee is in the department", async () => {
        expect(await taskActivityService.getRecentTaskActivity({ dept: "NOWHERE" })).toEqual([])
      })

      it("applies two filters together", async () => {
        const rows = await taskActivityService.getRecentTaskActivity({
          taskStatus: "COMPLETED",
          employeeId: author.id,
        })

        expect(rows.map((e) => e.content)).toEqual(["On done task"])
      })

      it("pages through a department filter", async () => {
        await taskActivityService.addComment(jadeTask.id, jade.id, "Second on Jade's task")

        const first = await taskActivityService.getRecentTaskActivity({ dept: "SALES", limit: 1 })
        const second = await taskActivityService.getRecentTaskActivity({ dept: "SALES", limit: 1, offset: 1 })

        expect(first).toHaveLength(1)
        expect(second).toHaveLength(1)
        expect(second[0].id).not.toBe(first[0].id)
      })
    })

    it("pages with an offset", async () => {
      await taskActivityService.addComment(task.id, author.id, "First")
      await taskActivityService.addComment(task.id, author.id, "Second")

      const page = await taskActivityService.getRecentTaskActivity({ limit: 1, offset: 1 })

      expect(page.map((e) => e.content)).toEqual(["First"])
    })
  })
})
