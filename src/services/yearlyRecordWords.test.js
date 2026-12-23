import { describe, expect, it } from "vitest"
import { WORDS, REPLACED_REASON } from "../../supabase/functions/_shared/yearlyRecord.ts"
import { PROJECT_TYPE_LABELS, STAGE_LABELS } from "@/constants/sor"
import { COMPLIANCE_LABEL, COMPONENT_AVAILABILITY_LABEL, COMPONENT_SOURCE_LABEL, COMPONENT_STATUS_LABEL } from "@/constants/costing"
import { GROUP_TASK_STATUS_OPTIONS, TASK_STATUS_OPTIONS } from "@/constants/activityLogStatusOptions"
import { APPROVAL_LABELS } from "@/components/purchase-request/queueList"
import { ITEM_STATUS_LABELS } from "@/constants/purchaseRequest"
import {
  IPAS_PAYMENT_KIND_LABELS,
  IPAS_PRIORITY_LABELS,
  IPAS_PURPOSE_LABELS,
  IPAS_SOURCE_LABELS,
  IPAS_STATE_LABELS,
  IPAS_STATUS_LABELS,
  IPAS_WITHHOLDING_LABELS,
} from "@/constants/ipas"
import { TRANSMITTAL_ORIGIN_LABELS, TRANSMITTAL_PRIORITY_LABELS, TRANSMITTAL_RATING_LABELS, TRANSMITTAL_STATE_LABELS } from "@/constants/transmittals"
import { PRIORITY_OPTIONS } from "@/constants/task"
import { ACTIVITY_TYPE_LABEL, MEETING_STATUS_LABEL, MEETING_TYPE_LABEL } from "@/services/meetingRequestService"
import meetingSource from "@/services/meetingRequestService.js?raw"
import { statusOf } from "@/pages/hr/offsets/_components/leaveDisplay"

const labels = (options) => Object.fromEntries(options.filter((o) => o.value !== "ALL").map((o) => [o.value, o.label]))

// The edge function cannot import from src/, so the yearly record (#1847) keeps its own copy of the words the
// screens use. These fail when a screen's word changes and the copy does not.
describe("the yearly record's words are the screens' words", () => {
  it.each([
    ["projectType", PROJECT_TYPE_LABELS],
    ["stage", STAGE_LABELS],
    ["itemStatus", ITEM_STATUS_LABELS],
    ["ipasState", IPAS_STATE_LABELS],
    ["ipasStatus", IPAS_STATUS_LABELS],
    ["ipasPriority", IPAS_PRIORITY_LABELS],
    ["ipasSource", IPAS_SOURCE_LABELS],
    ["ipasPurpose", IPAS_PURPOSE_LABELS],
    ["ipasWithholding", IPAS_WITHHOLDING_LABELS],
    ["ipasPaymentKind", IPAS_PAYMENT_KIND_LABELS],
    ["transmittalState", TRANSMITTAL_STATE_LABELS],
    ["transmittalOrigin", TRANSMITTAL_ORIGIN_LABELS],
    ["transmittalPriority", TRANSMITTAL_PRIORITY_LABELS],
    ["rating", TRANSMITTAL_RATING_LABELS],
    ["taskPriority", labels(PRIORITY_OPTIONS)],
    ["taskStatus", labels(TASK_STATUS_OPTIONS)],
    ["groupTaskStatus", labels(GROUP_TASK_STATUS_OPTIONS)],
    ["approval", APPROVAL_LABELS],
    ["compliance", COMPLIANCE_LABEL],
    ["componentStatus", COMPONENT_STATUS_LABEL],
    ["componentAvailability", COMPONENT_AVAILABILITY_LABEL],
    ["componentSource", COMPONENT_SOURCE_LABEL],
    ["activityStage", MEETING_STATUS_LABEL],
    ["activityType", ACTIVITY_TYPE_LABEL],
    ["meetingType", MEETING_TYPE_LABEL],
  ])("%s", (name, screen) => {
    expect(WORDS[name]).toEqual(screen)
  })

  it("time off and overtime statuses", () => {
    for (const [status, label] of Object.entries(WORDS.leaveStatus)) {
      // A pending request reads "Pending" until its day has passed.
      expect(statusOf({ status, date: "2999-01-01" }).label).toBe(label)
    }
  })

  it("the reason on a replaced series date", () => {
    expect(meetingSource).toContain(`'${REPLACED_REASON}'`)
  })
})
