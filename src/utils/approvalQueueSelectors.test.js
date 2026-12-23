import { describe, expect, it } from "vitest"

import { TASK_STATUS } from "../constants/status.js"
import {
    hoursSince,
    isStaleSince,
    selectHrPending,
    selectHrVerified,
    selectManagerDecided,
    selectManagerPending,
    selectTasksWaitingOn,
} from "./approvalQueue.js"

// The queue selectors the three Approval Center pages (and their tab counts)
// share. Kept apart from approvalQueue.test.js, which covers the filter bar.

const NOW = new Date("2026-08-20T15:00:00+08:00").getTime()
const ago = (h) => new Date(NOW - h * 3600000).toISOString()

const HEAD = "head-1"
let seq = 0
const task = (over = {}) => ({
    id: `t${++seq}`,
    loggedById: "emp-1",
    status: TASK_STATUS.AWAITING_APPROVAL,
    priority: "NORMAL",
    createdAt: ago(5),
    ...over,
})
const head = { userId: HEAD, isHead: true, isSuperAdmin: false, reportedToMeOnly: true }

describe("hoursSince / isStaleSince", () => {
    it("measures from any clock, not just createdAt", () => {
        expect(hoursSince(ago(3), NOW)).toBeCloseTo(3)
        expect(isStaleSince(ago(48), NOW)).toBe(true)
        expect(isStaleSince(ago(47), NOW)).toBe(false)
    })

    it("never calls an undateable record stale", () => {
        expect(hoursSince(null, NOW)).toBeNull()
        expect(isStaleSince("not a date", NOW)).toBe(false)
    })
})

describe("selectManagerPending", () => {
    it("takes open tasks reported to this head, and only those", () => {
        const mine = task({ reportedTo: HEAD })
        const theirs = task({ reportedTo: "head-2" })
        const done = task({ reportedTo: HEAD, status: TASK_STATUS.COMPLETE })

        expect(selectManagerPending([mine, theirs, done], head)).toEqual([mine])
    })

    it("sends a task whose named head has left or stepped down to its department's heads", () => {
        const orphaned = task({ reportedTo: "head-gone", reportedToCanGrade: false, subDepartment: "IT" })

        expect(selectManagerPending([orphaned], { ...head, userSubDept: "IT" })).toEqual([orphaned])
        expect(selectManagerPending([orphaned], { ...head, userSubDept: "SALES" })).toEqual([])
    })

    it("widens to every open task on the System-wide scope", () => {
        const theirs = task({ reportedTo: "head-2" })

        expect(selectManagerPending([theirs], { ...head, reportedToMeOnly: false })).toEqual([theirs])
    })

    it("never hands a reviewer their own task", () => {
        expect(selectManagerPending([task({ reportedTo: HEAD, loggedById: HEAD })], head)).toEqual([])
    })

    it("is empty for someone who is neither a head nor a super admin", () => {
        expect(selectManagerPending([task({ reportedTo: HEAD })], { ...head, isHead: false })).toEqual([])
    })

    it("routes a legacy AWAITING_APPROVAL task to its own department's head", () => {
        const legacy = task({ subDepartment: "IT" })

        expect(selectManagerPending([legacy], { ...head, userSubDept: "IT" })).toEqual([legacy])
        expect(selectManagerPending([legacy], { ...head, userSubDept: "SALES" })).toEqual([])
    })

    it("keeps a legacy AWAITING_APPROVAL Marketing task off the department head's queue, but on System-wide", () => {
        const legacy = task({ subDepartment: "MARKETING" })
        const ctx = { ...head, userSubDept: "MARKETING" }

        expect(selectManagerPending([legacy], ctx)).toEqual([])
        expect(selectManagerPending([legacy], { ...ctx, reportedToMeOnly: false })).toEqual([legacy])
    })

    it("puts high priority first, then the oldest", () => {
        const old = task({ reportedTo: HEAD, createdAt: ago(30) })
        const fresh = task({ reportedTo: HEAD, createdAt: ago(1) })
        const urgent = task({ reportedTo: HEAD, createdAt: ago(2), priority: "HIGH" })

        expect(selectManagerPending([fresh, old, urgent], head)).toEqual([urgent, old, fresh])
    })
})

describe("selectManagerDecided", () => {
    it("lists what this head graded, newest decision first", () => {
        const a = task({ status: TASK_STATUS.COMPLETE, evaluatedById: HEAD, evaluatedAt: ago(10) })
        const b = task({ status: TASK_STATUS.COMPLETE, evaluatedById: HEAD, evaluatedAt: ago(2) })
        const other = task({ status: TASK_STATUS.COMPLETE, evaluatedById: "head-2" })

        expect(selectManagerDecided([a, other, b], head)).toEqual([b, a])
    })

    it("shows a super admin every graded task on the System-wide scope", () => {
        const other = task({ status: TASK_STATUS.COMPLETE, evaluatedById: "head-2" })

        expect(selectManagerDecided([other], { userId: "sa", isSuperAdmin: true, reportedToMeOnly: false })).toEqual([other])
    })
})

describe("selectHrPending / selectHrVerified", () => {
    const graded = (over = {}) => task({ status: TASK_STATUS.COMPLETE, evaluatedById: HEAD, hrVerified: false, ...over })

    it("waits on HR only once a head has graded it", () => {
        const ready = graded()
        const ungraded = task({ status: TASK_STATUS.COMPLETE, evaluatedById: null })
        const signed = graded({ hrVerified: true })

        expect(selectHrPending([ready, ungraded, signed], "hr-1")).toEqual([ready])
        expect(selectHrVerified([ready, ungraded, signed], "hr-1")).toEqual([signed])
    })

    it("orders HR's queue by when the grade landed, oldest first", () => {
        const early = graded({ evaluatedAt: ago(40), createdAt: ago(1) })
        const late = graded({ evaluatedAt: ago(2), createdAt: ago(90) })

        expect(selectHrPending([late, early], "hr-1")).toEqual([early, late])
    })

    it("keeps HR's own tasks out of their queue", () => {
        expect(selectHrPending([graded({ loggedById: "hr-1" })], "hr-1")).toEqual([])
    })
})

describe("selectTasksWaitingOn", () => {
    const user = (over = {}) => ({ id: HEAD, department: "SALES", ...over })

    it("a head gets their grade queue, from any month and any department that reports to them", () => {
        const tasks = [
            task({ reportedTo: HEAD, createdAt: "2026-05-01T09:00:00+08:00" }),
            task({ reportedTo: HEAD, creator: { department: "OPERATIONS" } }),
            task({ reportedTo: "someone-else" }),
        ]
        expect(selectTasksWaitingOn(tasks, user({ is_head: true })).map((t) => t.id)).toEqual(
            selectManagerPending(tasks, { ...head, userDept: "SALES" }).map((t) => t.id),
        )
        expect(selectTasksWaitingOn(tasks, user({ is_head: true }))).toHaveLength(2)
    })

    it("HR gets graded tasks to verify; a head who is also HR gets both, each task once", () => {
        const graded = task({ status: TASK_STATUS.COMPLETE, hrVerified: false, evaluatedById: "h2", reportedTo: HEAD })
        const toGrade = task({ reportedTo: HEAD })
        expect(selectTasksWaitingOn([graded, toGrade], user({ accessRights: { hr: "full" } })).map((t) => t.id)).toEqual([graded.id])
        expect(selectTasksWaitingOn([graded, toGrade], user({ accessRights: { hr: "full" }, is_head: true }))).toHaveLength(2)
    })

    it("someone who is neither a head nor HR has no tasks waiting on them", () => {
        expect(selectTasksWaitingOn([task({ reportedTo: HEAD })], user())).toEqual([])
    })
})
