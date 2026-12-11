import { beforeEach, describe, expect, it } from "vitest"
import { meetingRequestService } from "./meetingRequestService"
import { insertRow } from "@/test/db/store"
import { makeEmployee, makeHead, makeHrEmployee } from "@/test/factories"

/**
 * #624: the HR queue. Answers go through the approval engine (#1529), which writes the event row, the audit
 * line and the notices; that is proven in the policy tier (1515-approval-activity).
 */
describe("meetingRequestService HR queue", () => {
  let head, hr, applicant, facilitator, participant, request

  beforeEach(() => {
    const venue = insertRow("calendar_venues", { name: "Conference Room", active: true, sort_order: 1 })
    head = makeHead({ name: "Head Honcho" })
    hr = makeHrEmployee({ name: "HR Officer" })
    applicant = makeEmployee({ name: "Ana Reyes" })
    facilitator = makeHead({ name: "Fay Facilitator" })
    participant = makeEmployee({ name: "Pat Cruz" })
    request = insertRow("meeting_requests", {
      applicant_id: applicant.id, venue_id: venue.id, starts_at: "2031-03-10T01:00:00.000Z", ends_at: "2031-03-10T02:00:00.000Z",
      facilitator_id: facilitator.id, purpose: "Planning", guests: [], status: "PENDING_HEAD", head_id: head.id,
    })
    insertRow("meeting_request_participants", { request_id: request.id, employee_id: participant.id })
  })

  it("only HR and Super Admins have a queue, and it holds the pending-HR requests", async () => {
    insertRow("meeting_requests", { ...request, id: undefined, status: "PENDING_HR", head_id: null, starts_at: "2031-03-12T01:00:00.000Z", ends_at: "2031-03-12T02:00:00.000Z" })

    expect(await meetingRequestService.listPendingForApprover({ employeeId: head.id })).toEqual([])
    const queue = await meetingRequestService.listPendingForApprover({ employeeId: hr.id, isHr: true })
    expect(queue.map((r) => r.status)).toEqual(["PENDING_HR"])
  })
})
