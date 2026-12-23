import { beforeEach, describe, expect, it } from "vitest"
import { notificationService } from "./notificationService"
import { waitForNetworkIdle } from "@/test/network"
import { makeEmployee, makeHead, makeHrEmployee, makeNotification, makeSuperAdmin } from "@/test/factories"
import { stubEdgeFunction, stubRpc } from "@/test/msw/server"
import { db } from "@/test/db/store"

/**
 * Notifications decide who finds out that something needs their attention.
 * The routing rules — role broadcasts and department-head targeting — are what
 * keeps a leave request in front of HR and out of everyone else's drawer.
 */
describe("notificationService", () => {
  let recipient

  beforeEach(() => {
    recipient = makeEmployee({ name: "Ana Reyes" })
  })

  describe("marking a chat read", () => {
    it("marks every unread message of that one chat read, beyond the first page too", async () => {
      const other = makeEmployee({ name: "Ben Cruz" })
      const chat = "11111111-1111-4111-8111-111111111111"
      const otherChat = "22222222-2222-4222-8222-222222222222"
      for (let i = 0; i < 60; i++) {
        makeNotification({ recipient_id: recipient.id, type: i % 2 ? "GROUP_TASK_COMMENT" : "COMMITTEE_TASK_COMMENT", reference_id: chat, is_read: false })
      }
      const elsewhere = makeNotification({ recipient_id: recipient.id, type: "GROUP_TASK_COMMENT", reference_id: otherChat, is_read: false })
      const theirs = makeNotification({ recipient_id: other.id, type: "GROUP_TASK_COMMENT", reference_id: chat, is_read: false })

      await notificationService.markChatAsRead(recipient.id, ["GROUP_TASK_COMMENT", "COMMITTEE_TASK_COMMENT"], chat)

      const rows = db.rows("notifications")
      expect(rows.filter((n) => n.reference_id === chat && n.recipient_id === recipient.id).every((n) => n.is_read)).toBe(true)
      expect(rows.find((n) => n.id === elsewhere.id).is_read).toBe(false)
      expect(rows.find((n) => n.id === theirs.id).is_read).toBe(false)
    })
  })

  describe("reading", () => {
    it("returns only the reader's own notifications, newest first", async () => {
      const other = makeEmployee({ name: "Ben Cruz" })
      makeNotification({ recipient_id: recipient.id, title: "First" })
      makeNotification({ recipient_id: recipient.id, title: "Second" })
      makeNotification({ recipient_id: other.id, title: "Not yours" })

      const mine = await notificationService.getMyNotifications(recipient.id)

      expect(mine.map((n) => n.title)).toEqual(["Second", "First"])
    })

    it("attaches the sender so the drawer can show who acted", async () => {
      const sender = makeHead({ name: "Head Ito", department: "IT", avatar_path: "head.png" })
      makeNotification({ recipient_id: recipient.id, sender_id: sender.id })

      const [notification] = await notificationService.getMyNotifications(recipient.id)

      expect(notification.sender).toMatchObject({ name: "Head Ito", department: "IT" })
    })

    it("returns nothing for a missing user", async () => {
      expect(await notificationService.getMyNotifications(null)).toEqual([])
    })

    it("caps the drawer at fifty entries", async () => {
      for (let i = 0; i < 55; i += 1) makeNotification({ recipient_id: recipient.id })

      expect(await notificationService.getMyNotifications(recipient.id)).toHaveLength(50)
    })
  })

  describe("unread count", () => {
    it("asks the server, so it counts past the fifty the drawer loads", async () => {
      stubRpc("my_unread_notification_count", () => 73)

      expect(await notificationService.getUnreadCount()).toBe(73)
    })

    it("is zero when the server says nothing", async () => {
      stubRpc("my_unread_notification_count", () => null)

      expect(await notificationService.getUnreadCount()).toBe(0)
    })

    it("fails loudly when the server errors", async () => {
      stubRpc("my_unread_notification_count", () => {
        throw new Error("boom")
      })

      await expect(notificationService.getUnreadCount()).rejects.toThrow()
    })
  })

  describe("read state", () => {
    it("marks one notification read", async () => {
      const notification = makeNotification({ recipient_id: recipient.id })

      await notificationService.markAsRead(notification.id)

      const [stored] = await notificationService.getMyNotifications(recipient.id)
      expect(stored.is_read).toBe(true)
    })

    it("marks one notification unread again", async () => {
      const notification = makeNotification({ recipient_id: recipient.id, is_read: true })

      await notificationService.markAsUnread(notification.id)

      const [stored] = await notificationService.getMyNotifications(recipient.id)
      expect(stored.is_read).toBe(false)
    })

    it("marks every unread notification read without touching anyone else's", async () => {
      const other = makeEmployee({ name: "Ben Cruz" })
      makeNotification({ recipient_id: recipient.id })
      makeNotification({ recipient_id: recipient.id })
      makeNotification({ recipient_id: other.id })

      await notificationService.markAllAsRead(recipient.id)

      const mine = await notificationService.getMyNotifications(recipient.id)
      const theirs = await notificationService.getMyNotifications(other.id)
      expect(mine.every((n) => n.is_read)).toBe(true)
      expect(theirs[0].is_read).toBe(false)
    })

    it("does nothing without a user", async () => {
      await expect(notificationService.markAllAsRead(null)).resolves.toBeUndefined()
    })
  })

  describe("deleting", () => {
    it("removes the notification from the drawer", async () => {
      const notification = makeNotification({ recipient_id: recipient.id })

      await notificationService.deleteNotification(notification.id)

      expect(await notificationService.getMyNotifications(recipient.id)).toEqual([])
    })
  })

  describe("push-eligible types", () => {
    it("sends a push type through the edge function instead of inserting directly", async () => {
      let invoked
      stubEdgeFunction("send-push", (body) => {
        invoked = body
        return { success: true }
      })

      await notificationService.createNotification({
        recipient_id: recipient.id,
        sender_id: "sender-1",
        type: "TASK_ASSIGNED",
        title: "New task",
        message: "You were assigned a task",
        reference_id: "task-1",
      })

      expect(invoked).toEqual({
        recipient_id: recipient.id,
        sender_id: "sender-1",
        type: "TASK_ASSIGNED",
        title: "New task",
        message: "You were assigned a task",
        reference_id: "task-1",
      })
      // The edge function is responsible for the row; nothing lands here.
      expect(await notificationService.getMyNotifications(recipient.id)).toEqual([])
    })

    it("still lands the in-app row when the push function is unreachable", async () => {
      // A local stack whose edge runtime is down, or a function that is not
      // deployed, answers 503/404. `functions.invoke` reports that as a value,
      // not a throw, so the assignee used to get no notification at all.
      stubEdgeFunction("send-push", () => new Response("down", { status: 503 }))

      await notificationService.createNotification({
        recipient_id: recipient.id,
        type: "TASK_ASSIGNED",
        title: "New task",
        message: "You were assigned a task",
        reference_id: "task-1",
      })

      const [stored] = await notificationService.getMyNotifications(recipient.id)
      expect(stored).toMatchObject({ type: "TASK_ASSIGNED", reference_id: "task-1" })
    })

    it("does not write a second row when the push function already did", async () => {
      stubEdgeFunction("send-push", () => ({ success: true }))

      await notificationService.createNotification({
        recipient_id: recipient.id,
        type: "GROUP_ASSIGNED",
        title: "Assigned",
        message: "You were assigned",
      })

      expect(await notificationService.getMyNotifications(recipient.id)).toEqual([])
    })

    it("still inserts directly for a type outside the push list", async () => {
      await notificationService.createNotification({
        recipient_id: recipient.id,
        type: "TASK_COMPLETED",
        title: "Done",
        message: "A task was completed",
      })

      const [stored] = await notificationService.getMyNotifications(recipient.id)
      expect(stored.type).toBe("TASK_COMPLETED")
    })

    it("routes a push-eligible role broadcast through the edge function, once per recipient", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      const boss = makeSuperAdmin({ name: "Boss" })
      const reached = []
      stubEdgeFunction("send-push", (body) => {
        reached.push(body.recipient_id)
        return { success: true }
      })

      await notificationService.broadcastToRole(["HR", "SUPER_ADMIN"], {
        type: "OVERTIME_REQUEST",
        title: "New request",
        message: "Someone applied",
      })

      expect(reached.sort()).toEqual([boss.id, hr.id].sort())
      expect(await recipientsOf()).toEqual([])
    })

    it("routes a push-eligible department-head notification through the edge function", async () => {
      const itHead = makeHead({ name: "IT Head", department: "IT", sub_department: null })
      const reached = []
      stubEdgeFunction("send-push", (body) => {
        reached.push(body.recipient_id)
        return { success: true }
      })

      await notificationService.notifyHeadByDepartment("IT", null, {
        type: "OVERTIME_REQUEST",
        title: "New request",
        message: "Someone applied",
      })

      expect(reached).toEqual([itHead.id])
      expect(await recipientsOf()).toEqual([])
    })
  })

  describe("role broadcasts", () => {
    it("reaches HR and super admins, and nobody else", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      const boss = makeSuperAdmin({ name: "Boss" })
      const head = makeHead({ name: "Head Ito" })

      await notificationService.broadcastToRole(["HR", "SUPER_ADMIN"], {
        type: "NEW_TASK_SUBMITTED",
        title: "New request",
        message: "Someone applied",
      })
      await waitForNetworkIdle()

      const reached = await recipientsOf()
      expect(reached.sort()).toEqual([boss.id, hr.id].sort())
      expect(reached).not.toContain(head.id)
      expect(reached).not.toContain(recipient.id)
    })

    it("reaches heads when the broadcast names that role", async () => {
      const head = makeHead({ name: "Head Ito" })

      await notificationService.broadcastToRole(["HEAD"], {
        type: "NEW_TASK_SUBMITTED",
        title: "New task",
        message: "Please review",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([head.id])
    })

    it("can leave super admins out of an HR-only signal", async () => {
      const hr = makeHrEmployee({ name: "HR Officer" })
      makeSuperAdmin({ name: "Boss" })

      await notificationService.broadcastToRole(["HR", "SUPER_ADMIN"], {
        type: "NEW_TASK_SUBMITTED",
        title: "HR only",
        message: "For HR",
        excludeSuperAdmin: true,
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([hr.id])
    })

    it("skips deactivated accounts", async () => {
      makeHrEmployee({ name: "Former HR", is_deleted: true })

      await notificationService.broadcastToRole(["HR"], {
        type: "NEW_TASK_SUBMITTED",
        title: "New request",
        message: "Someone applied",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([])
    })

    it("sends one notification even to someone holding two of the roles", async () => {
      const both = makeEmployee({ name: "HR Boss", accessRights: { hr: "full", super_admin: "full" } })

      await notificationService.broadcastToRole(["HR", "SUPER_ADMIN"], {
        type: "NEW_TASK_SUBMITTED",
        title: "New request",
        message: "Someone applied",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([both.id])
    })
  })

  describe("department-head targeting", () => {
    it("notifies the head of the matching department", async () => {
      const itHead = makeHead({ name: "IT Head", department: "IT", sub_department: null })
      makeHead({ name: "Sales Head", department: "SALES", sub_department: null })

      await notificationService.notifyHeadByDepartment("IT", null, {
        type: "NEW_TASK_SUBMITTED",
        title: "New task",
        message: "Please review",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([itHead.id])
    })

    it("prefers the sub-department head when the task has one", async () => {
      const infraHead = makeHead({ name: "Infra Head", department: "IT", sub_department: "Infra" })
      const itHead = makeHead({ name: "IT Head", department: "IT", sub_department: null })

      await notificationService.notifyHeadByDepartment("IT", "Infra", {
        type: "NEW_TASK_SUBMITTED",
        title: "New task",
        message: "Please review",
      })
      await waitForNetworkIdle()

      const reached = await recipientsOf()
      expect(reached).toContain(infraHead.id)
      expect(reached).toContain(itHead.id)
    })

    it("matches department names case-insensitively and ignores padding", async () => {
      const head = makeHead({ name: "IT Head", department: " it ", sub_department: null })

      await notificationService.notifyHeadByDepartment("IT", null, {
        type: "NEW_TASK_SUBMITTED",
        title: "New task",
        message: "Please review",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([head.id])
    })

    it("sends nothing when no head matches", async () => {
      makeHead({ name: "Sales Head", department: "SALES", sub_department: null })

      await notificationService.notifyHeadByDepartment("LEGAL", null, {
        type: "NEW_TASK_SUBMITTED",
        title: "New task",
        message: "Please review",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([])
    })

    it("does nothing when neither department nor sub-department is given", async () => {
      makeHead({ name: "IT Head", department: "IT" })

      await notificationService.notifyHeadByDepartment(null, null, {
        type: "NEW_TASK_SUBMITTED",
        title: "New task",
        message: "Please review",
      })
      await waitForNetworkIdle()

      expect(await recipientsOf()).toEqual([])
    })
  })
})

async function recipientsOf() {
  const { db } = await import("@/test/db/store")
  return db.rows("notifications").map((n) => n.recipient_id)
}

describe("notificationService.getOlderNotifications", () => {
  // One action can notify a person many times in the same instant. When the
  // newest page of 50 ended among them, "Load older" asked only for older
  // times and the rest of that instant never showed.
  it("keeps every notification when a page ends among ones sent at the same time", async () => {
    const me = makeEmployee()
    const at = (n) => new Date(Date.UTC(2026, 0, 1, 8, 0, n)).toISOString()
    for (let n = 1; n <= 60; n += 1) {
      // Notifications 5 to 15 arrived in the same instant.
      makeNotification({ recipient_id: me.id, title: `N${n}`, created_at: at(n >= 5 && n <= 15 ? 5 : n) })
    }

    const newest = await notificationService.getMyNotifications(me.id)
    expect(newest).toHaveLength(50)
    const older = await notificationService.getOlderNotifications(me.id, newest[newest.length - 1])

    expect(new Set([...newest, ...older].map((n) => n.title)).size).toBe(60)
  })
})
