// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

const toast = vi.hoisted(() => vi.fn())
vi.mock("react-hot-toast", () => ({ default: toast }))

import { handleNotificationRoute } from "./notificationRouter"
import { LEGACY_MESSAGE, NO_REFERENCE_MESSAGE } from "./notificationTargets"

/**
 * Where a notification click lands depends on the reader's role: the same
 * "task approved" notification takes a head to the approvals queue and an
 * ordinary employee to their own task list. Getting this wrong drops people on
 * a page they have no permission to see.
 */
describe("handleNotificationRoute", () => {
  let navigate
  let onClose
  let dispatched

  beforeEach(() => {
    navigate = vi.fn()
    onClose = vi.fn()
    dispatched = []
    vi.spyOn(window, "dispatchEvent").mockImplementation((event) => {
      dispatched.push({ type: event.type, detail: event.detail })
      return true
    })
  })

  const employee = { isHead: false }
  const head = { isHead: true }
  const hr = { accessRights: { hr: "full" } }
  const superAdmin = { accessRights: { super_admin: "full" } }

  describe("task notifications", () => {
    it("sends an ordinary employee to their own task list", () => {
      handleNotificationRoute(
        { type: "TASK_APPROVED", reference_id: "task-1" },
        employee,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatched).toEqual([
        { type: "OPEN_ENTITY_DETAILS", detail: { id: "task-1", type: "TASK" } },
      ])
    })

    it("sends a head to the approvals queue", () => {
      handleNotificationRoute(
        { type: "TASK_SUBMITTED", reference_id: "task-2" },
        head,
        navigate,
        onClose,
      )

      expect(navigate).toHaveBeenCalledWith("/approvals/tasks?record=task-2")
    })

    it("sends a super admin to the approvals queue", () => {
      handleNotificationRoute(
        { type: "TASK_SUBMITTED", reference_id: "task-3" },
        superAdmin,
        navigate,
        onClose,
      )

      expect(navigate).toHaveBeenCalledWith("/approvals/tasks?record=task-3")
    })

    it("sends HR to Task Approvals, where verification lives", () => {
      handleNotificationRoute(
        { type: "TASK_SUBMITTED", reference_id: "task-4" },
        hr,
        navigate,
        onClose,
      )

      expect(navigate).toHaveBeenCalledWith("/approvals/tasks?record=task-4")
    })

    it("routes an HR user who is also a head to the one queue holding both steps", () => {
      // Head grade and HR verification share Task Approvals, so a head-approved
      // task opens there, at its HR step.
      handleNotificationRoute(
        { type: "TASK_APPROVED_BY_HEAD", reference_id: "task-5" },
        { isHead: true, accessRights: { hr: "full" } },
        navigate,
        onClose,
      )

      expect(navigate).toHaveBeenCalledWith("/approvals/tasks?record=task-5")
    })

    it("accepts the snake_case role flags the database returns", () => {
      handleNotificationRoute(
        { type: "TASK_SUBMITTED", reference_id: "task-6" },
        { is_head: true },
        navigate,
        onClose,
      )

      expect(navigate).toHaveBeenCalledWith("/approvals/tasks?record=task-6")
    })
  })

  describe("group notifications", () => {
    it("opens the group task chat for a group task reaction", () => {
      handleNotificationRoute(
        { type: "GROUP_TASK_REACTION", reference_id: "ct-2" },
        head,
        navigate,
        onClose,
      )

      // Opens over the current page: the address names the chat, no jump.
      expect(navigate).toHaveBeenCalledWith({ search: "?chat=group-task:ct-2" })
      expect(dispatched).toEqual([])
    })

    it("still opens a personal task for a personal task reaction", () => {
      handleNotificationRoute(
        { type: "TASK_REACTION", reference_id: "task-9" },
        head,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatched).toEqual([
        { type: "OPEN_ENTITY_DETAILS", detail: { id: "task-9", type: "TASK" } },
      ])
    })

    it("opens the chat modal for a group comment", () => {
      handleNotificationRoute(
        { type: "GROUP_TASK_COMMENT", reference_id: "ct-1" },
        employee,
        navigate,
        onClose,
      )

      // Opens over the current page: the address names the chat, no jump.
      expect(navigate).toHaveBeenCalledWith({ search: "?chat=group-task:ct-1" })
      expect(dispatched).toEqual([])
    })

    // One step: going to the page first would drop unsaved work unasked and put the list behind the record.
    it("opens the task details for an assignment, in one step", () => {
      handleNotificationRoute(
        { type: "GROUP_ASSIGNED", reference_id: "ct-2" },
        employee,
        navigate,
        onClose,
      )

      expect(navigate.mock.calls).toEqual([["/group-tasks?open=group-task:ct-2"]])
      expect(dispatched).toEqual([])
    })

    it("opens the task details when a member finishes or HR is needed", () => {
      handleNotificationRoute(
        { type: "GROUP_MEMBER_DONE", reference_id: "ct-3" },
        employee,
        navigate,
        onClose,
      )
      handleNotificationRoute(
        { type: "GROUP_TASK_READY_FOR_HR", reference_id: "ct-4" },
        hr,
        navigate,
        onClose,
      )

      expect(navigate.mock.calls.map(([to]) => to)).toEqual([
        "/group-tasks?open=group-task:ct-3",
        "/group-tasks?open=group-task:ct-4",
      ])
    })
  })

  describe("mention notifications", () => {
    it("opens the group task's chat for a group-task mention, not the personal task list", () => {
      // Without an explicit branch, GROUP_TASK_MENTION matches
      // `includes("TASK")` and navigates to /tasks with a reference_id from
      // the committee_tasks table — nothing there matches, so the click does
      // nothing. This is the bug being fixed.
      handleNotificationRoute(
        { type: "GROUP_TASK_MENTION", reference_id: "ct-9" },
        employee,
        navigate,
        onClose,
      )

      // Opens over the current page: the address names the chat, no jump.
      expect(navigate).toHaveBeenCalledWith({ search: "?chat=group-task:ct-9" })
      expect(dispatched).toEqual([])
    })

    it("opens the SOR through the global modal for an SOR mention, not the register", () => {
      handleNotificationRoute(
        { type: "OPPORTUNITY_MENTION", reference_id: "opp-7" },
        employee,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatched).toEqual([
        { type: "OPEN_ENTITY_DETAILS", detail: { id: "opp-7", type: "OPPORTUNITY" } },
      ])
    })

    it("opens the task's chat for a task mention, regardless of the reader's role", () => {
      // A mention can land on anyone named in the comment, not just the task
      // owner or their head — routing by role (like the generic TASK branch
      // does) can drop a head or HR mention onto an approvals queue that
      // doesn't contain this task at all.
      handleNotificationRoute(
        { type: "TASK_MENTION", reference_id: "task-42" },
        head,
        navigate,
        onClose,
      )

      // Opens over the current page: the address names the chat, no jump.
      expect(navigate).toHaveBeenCalledWith({ search: "?chat=task:task-42" })
      expect(dispatched).toEqual([])
    })
  })

  describe("opportunity notifications", () => {
    it("opens the opportunity on the pipeline page", () => {
      handleNotificationRoute(
        { type: "OPPORTUNITY_STAGE_CHANGED", reference_id: "opp-1" },
        employee,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatched).toEqual([
        { type: "OPEN_ENTITY_DETAILS", detail: { id: "opp-1", type: "OPPORTUNITY" } },
      ])
    })

    it("opens the deal a Stage Participant was just called into", () => {
      // ADR 0021: a participant gets no register row, so this notification is
      // their only route in. It must NOT navigate to /sors — that page's
      // deep-link fetch is getOpportunityById, which RLS gives them no row
      // for, so the modal would never open and the click would look dead.
      const dispatch = vi.spyOn(window, "dispatchEvent")

      handleNotificationRoute(
        { type: "SOR_STAGE_PARTICIPANT_ADDED", reference_id: "opp-9" },
        employee,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "OPEN_ENTITY_DETAILS",
          detail: { id: "opp-9", type: "OPPORTUNITY" },
        }),
      )
      dispatch.mockRestore()
    })

    it("opens the SOR a Bid Decision notification names (#320)", () => {
      // The Deal Team may only reach the matrix through the modal; a No-go or Revise carries the SOR id.
      const dispatch = vi.spyOn(window, "dispatchEvent")

      handleNotificationRoute({ type: "SOR_BID_DECISION", reference_id: "opp-3" }, employee, navigate, onClose)

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "OPEN_ENTITY_DETAILS", detail: { id: "opp-3", type: "OPPORTUNITY", view: "pms" } }),
      )
      dispatch.mockRestore()
    })

    it.each([
      "PURCHASE_REQUEST_OPENED",
      "PURCHASE_REQUEST_BUYER",
      "PURCHASE_REQUEST_BUYER_SET",
      "PURCHASE_REQUEST_ITEM_STATUS",
      "PURCHASE_REQUEST_ITEM_ADDED",
      "PURCHASE_REQUEST_MESSAGE",
      "PURCHASE_REQUEST_MENTION",
      "PURCHASE_REQUEST_APPROVAL_ANSWERED",
    ])("opens the Purchase Request a %s names", (type) => {
      // #307. None of these may contain "TASK": the generic branch below
      // would send them to the task pages.
      expect(type).not.toContain("TASK")
      handleNotificationRoute({ type, reference_id: "pr-1" }, employee, navigate, onClose)

      // #309: a modal over the current page, not a navigation.
      const dispatch = vi.spyOn(window, "dispatchEvent")
      handleNotificationRoute({ type, reference_id: "pr-1" }, employee, navigate, onClose)
      expect(navigate).not.toHaveBeenCalled()
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "OPEN_ENTITY_DETAILS",
          detail: { id: "pr-1", type: "PURCHASE_REQUEST", focusChat: type === "PURCHASE_REQUEST_MENTION", ...(type === "PURCHASE_REQUEST_MESSAGE" || type === "PURCHASE_REQUEST_MENTION" ? { tab: "chat" } : type === "PURCHASE_REQUEST_ITEM_STATUS" ? { tab: "items" } : {}) },
        }),
      )
      dispatch.mockRestore()
      expect(onClose).toHaveBeenCalled()
    })

    it("opens a request waiting for approval in the Approval Center, like a leave waiting on its head (spec #1493)", () => {
      handleNotificationRoute({ type: "PURCHASE_REQUEST_APPROVAL_NEEDED", reference_id: "pr-1" }, employee, navigate, onClose)
      expect(navigate).toHaveBeenCalledWith("/approvals/purchase-requests?record=pr-1")
    })

    it("opens a new Memo, and a Memo reminder, on the Memos page (spec #1580)", () => {
      handleNotificationRoute({ type: "MEMO_POSTED", reference_id: "memo-1" }, employee, navigate, onClose)
      expect(navigate).toHaveBeenLastCalledWith("/memos?record=memo-1")
      handleNotificationRoute({ type: "MEMO_REMINDER", reference_id: "memo-2" }, employee, navigate, onClose)
      expect(navigate).toHaveBeenLastCalledWith("/memos?record=memo-2")
    })

    it("sends procurement notifications to the deal, not to purchasing's task", () => {
      // The naming is load-bearing. The branch above this one is
      // `type.includes("TASK")`, so calling these PROCUREMENT_TASK_* would
      // route sales into the task pages instead — silently, since both
      // branches navigate somewhere plausible. Sales' next move is finishing
      // the quotation, which happens on the SOR.
      for (const type of [
        "OPPORTUNITY_PROCUREMENT_REQUESTED",
        "OPPORTUNITY_PROCUREMENT_RESOLVED",
      ]) {
        navigate.mockClear()
        handleNotificationRoute({ type, reference_id: "opp-9" }, employee, navigate, onClose)

        expect(navigate).not.toHaveBeenCalled()
        expect(dispatched.at(-1)).toEqual({
          type: "OPEN_ENTITY_DETAILS",
          detail: { id: "opp-9", type: "OPPORTUNITY" },
        })
      }
    })

    it("keeps purchasing's own warning on the task pages", () => {
      // The buyer's open requisition is the thing they need to look at, so
      // this one keeps the TASK substring deliberately.
      handleNotificationRoute(
        { type: "PROCUREMENT_TASK_DEAL_LOST", reference_id: "task-77" },
        employee,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(dispatched).toEqual([
        { type: "OPEN_ENTITY_DETAILS", detail: { id: "task-77", type: "TASK" } },
      ])
    })
  })

  describe("notifications with nowhere to go", () => {
    it("closes the drawer without navigating for an unrecognised type", () => {
      handleNotificationRoute(
        { type: "NOT_A_REAL_TYPE", reference_id: "x-1" },
        hr,
        navigate,
        onClose,
      )

      expect(navigate).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalled()
    })

    it("closes the drawer when the notification carries no reference", () => {
      // #1014: the click says "nothing to open" (see notificationRouter.fallbacks.test.js) and closes the bell.
      handleNotificationRoute({ type: "TASK_SUBMITTED" }, head, navigate, onClose)

      expect(navigate).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalled()
    })
  })

  it("opens a new bug report on the Bug Reports page", () => {
    handleNotificationRoute(
      { type: "BUG_REPORT_SUBMITTED", reference_id: "bug-1" },
      superAdmin,
      navigate,
      onClose,
    )

    expect(navigate).toHaveBeenCalledWith("/bug-reports?record=bug-1")
    expect(onClose).toHaveBeenCalled()
  })

  it("opens the report a bug report note was written on", () => {
    handleNotificationRoute(
      { type: "BUG_REPORT_NOTE", reference_id: "bug-1" },
      head,
      navigate,
      onClose,
    )

    expect(navigate).toHaveBeenCalledWith("/bug-reports?record=bug-1")
  })

  it("opens the IPAS a PO-changed notification names", () => {
    handleNotificationRoute(
      { type: "IPAS_PO_CHANGED", reference_id: "ipas-1" },
      employee,
      navigate,
      onClose,
    )

    expect(navigate).toHaveBeenCalledWith("/purchasing/ipas/ipas-1")
    expect(onClose).toHaveBeenCalled()
  })

  it("opens the IPAS an account-flagged notification names", () => {
    handleNotificationRoute(
      { type: "IPAS_ACCOUNT_FLAGGED", reference_id: "ipas-2" },
      employee,
      navigate,
      onClose,
    )

    expect(navigate).toHaveBeenCalledWith("/purchasing/ipas/ipas-2")
    expect(onClose).toHaveBeenCalled()
  })

  it("opens the Technical sheet of the SOR a rows-waiting notification names (#706)", () => {
    handleNotificationRoute(
      { type: "COSTING_EVALUATION_ASSIGNED", reference_id: "sor-1" },
      employee,
      navigate,
      onClose,
    )

    expect(navigate).toHaveBeenCalledWith("/technical/sor-1")
    expect(onClose).toHaveBeenCalled()
  })

  it("opens the S0 Evaluation sheet of the SOR a Compliance Officer notice names (#1582)", () => {
    handleNotificationRoute(
      { type: "COSTING_COMPLIANCE_OFFICER_NAMED", reference_id: "sor-1" },
      employee,
      navigate,
      onClose,
    )

    expect(navigate).toHaveBeenCalledWith("/technical/sor-1")
    expect(onClose).toHaveBeenCalled()
  })

  it.each(["COSTING_COMPLIANCE_REQUIRED", "COSTING_SUPPLIER_LACKS_CERT"])("opens the S0 Evaluation sheet of the SOR a %s notice names (#1589)", (type) => {
    handleNotificationRoute({ type, reference_id: "sor-1" }, employee, navigate, onClose)

    expect(navigate).toHaveBeenCalledWith("/technical/sor-1")
    expect(onClose).toHaveBeenCalled()
  })

  it("closes the drawer after every successful route", () => {
    handleNotificationRoute(
      { type: "TASK_SUBMITTED", reference_id: "task-9" },
      head,
      navigate,
      onClose,
    )

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  describe("fallbacks", () => {
    beforeEach(() => toast.mockClear())

    it("says there is nothing to open, and closes the bell, when there is no reference_id", () => {
      handleNotificationRoute({ type: "TASK_COMPLETED", reference_id: null }, {}, navigate, onClose)

      expect(toast).toHaveBeenCalledWith(NO_REFERENCE_MESSAGE)
      expect(NO_REFERENCE_MESSAGE).toBe("This notification has nothing to open")
      expect(navigate).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it("says the notification is from an older version for a legacy type", () => {
      handleNotificationRoute({ type: "SALES_COMMENT", reference_id: "x-1" }, {}, navigate, onClose)

      expect(toast).toHaveBeenCalledWith(LEGACY_MESSAGE)
      expect(navigate).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it("gives a type with no entry the same message", () => {
      handleNotificationRoute({ type: "NEVER_HEARD_OF_IT", reference_id: "x-1" }, {}, navigate, onClose)

      expect(toast).toHaveBeenCalledWith(LEGACY_MESSAGE)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it("stays quiet for a type that opens a page", () => {
      handleNotificationRoute({ type: "MEETING_REQUEST", reference_id: "m-1" }, {}, navigate, onClose)

      expect(toast).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  /** #1015: leave, offset, overtime and undertime notifications open the request. */
  describe("time-off notification targets", () => {
    const click = (type, reference_id) => {
      const navigate = vi.fn()
      handleNotificationRoute({ type, reference_id }, { isHead: true }, navigate, vi.fn())
      return navigate
    }

    it.each(["SIL_LEAVE_REQUEST", "OFFSET_LEAVE_REQUEST", "OVERTIME_REQUEST", "UNDERTIME_REQUEST"])(
      "%s opens the request in the Approval Center",
      (type) => {
        expect(click(type, "abc-1")).toHaveBeenCalledWith("/approvals/leaves?record=abc-1")
      },
    )

    it.each([
      "SIL_LEAVE_DECISION",
      "LWOP_LEAVE_HEAD_DECISION",
      "OFFSET_LEAVE_DECISION",
      "OVERTIME_HEAD_DECISION",
      "UNDERTIME_DECISION",
      "SIL_LEAVE_CANCELLED",
      "LWOP_LEAVE_CANCELLED",
    ])("%s opens the request in My Requests", (type) => {
      expect(click(type, "grp-9")).toHaveBeenCalledWith("/offsets?record=grp-9")
    })
  })
})

describe("Transmittal and retired Packing List notifications (#1017, #1539)", () => {
  it.each(["TRANSMITTAL_SUBMITTED", "TRANSMITTAL_CLOSED"])("%s opens the Transmittal page", (type) => {
    const navigate = vi.fn()
    const onClose = vi.fn()
    handleNotificationRoute({ type, reference_id: "slip-1" }, { id: "u1" }, navigate, onClose)
    expect(navigate).toHaveBeenCalledWith("/purchasing/transmittals/slip-1")
    expect(onClose).toHaveBeenCalled()
  })

  it("PACKING_LIST_REQUESTED opens the page that says Packing Lists are no longer used", () => {
    const navigate = vi.fn()
    const onClose = vi.fn()
    handleNotificationRoute({ type: "PACKING_LIST_REQUESTED", reference_id: "pl-1" }, { id: "u1" }, navigate, onClose)
    expect(navigate).toHaveBeenCalledWith("/purchasing/packing-lists/pl-1")
    expect(onClose).toHaveBeenCalled()
  })
})
