/**
 * Read-only gating for a cancelled group task (#396).
 *
 * A group task's own lifecycle can be CANCELLED (see groupTaskService.js), a
 * raw status value not modeled by GROUP_TASK_STATUS but written straight to
 * `committee_tasks.status`. Cancelled must open fully readable — including
 * chat — but no member can be ticked, no member added/edited/removed, and no
 * task-level edit or delete may happen.
 *
 * ChecklistTaskRenderer and GroupTaskMemberPanel are stubbed to small probes
 * so assertions read the `disabled`/visibility seam this ticket touches
 * rather than re-testing those components' own internals.
 */
import { screen, within, waitFor, fireEvent } from "@testing-library/react"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { renderWithProviders } from "@/test/support"
import GroupTaskDetailModal from "./GroupTaskDetailModal"
import toast, { toast as namedToast } from "react-hot-toast"
import { groupTaskService } from "@/services/groupTaskService"
import { meetingRequestService } from "@/services/meetingRequestService"
import { activitySettingsService } from "@/services/activitySettingsService"
import { DEFAULT_ACTIVITY_SETTINGS } from "@/utils/activitySettings"

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "creator-1", name: "Creator" } }),
}))

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      upsert: vi.fn(async () => ({ data: null, error: null })),
    })),
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() })),
    removeChannel: vi.fn(),
  },
}))

vi.mock("@/services/groupTaskActivityService", () => ({
  groupTaskActivityService: {
    getActivityForTask: vi.fn(async () => []),
    addComment: vi.fn(async () => ({})),
    subscribeToActivity: vi.fn(() => ({})),
    unsubscribeFromActivity: vi.fn(),
  },
}))

vi.mock("@/services/groupTaskService", () => ({
  groupTaskService: {
    getGroupTaskHistory: vi.fn(async () => []),
    updateMemberChecklist: vi.fn(async () => ({})),
  },
}))

vi.mock("@/services/groupRoleService", () => ({
  groupRoleService: { getRoles: vi.fn(async () => []) },
}))

vi.mock("@/services/groupTaskReferenceService", async (importActual) => ({
  ...(await importActual()),
  groupTaskReferenceService: { list: vi.fn(async () => []), search: vi.fn(async () => []), add: vi.fn(), remove: vi.fn() },
}))

vi.mock("@/services/groupTaskTemplateService", () => ({
  groupTaskTemplateService: { createTemplate: vi.fn(async () => ({})) },
}))

vi.mock("@/hooks/useEmployeeAvatarMap", () => ({
  useEmployeeAvatarMap: () => new Map(),
}))

vi.mock("@/services/meetingRequestService", async (importActual) => ({
  ...(await importActual()),
  meetingRequestService: { liveGroupTaskActivity: vi.fn(async () => null) },
}))
vi.mock("@/services/activitySettingsService", () => ({ activitySettingsService: { get: vi.fn() } }))
vi.mock("@/components/calendar/MeetingRequestDialog", () => ({
  default: ({ initial }) => <div data-testid="activity-form">{JSON.stringify(initial.groupTask)}</div>,
}))
const mockNavigate = vi.fn()
vi.mock("react-router", async (importActual) => ({ ...(await importActual()), useNavigate: () => mockNavigate }))

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(), custom: vi.fn() }),
  toast: Object.assign(vi.fn(), { custom: vi.fn(), dismiss: vi.fn() }),
}))

vi.mock("./GroupRoleManagerModal", () => ({ default: () => null }))
vi.mock("./SaveGroupTaskTemplateModal", () => ({ default: () => null }))
vi.mock("@/components/HistoryTimeline", () => ({ default: () => <div>HistoryTimeline</div> }))
vi.mock("@/components/sor/SorLink", () => ({ default: () => null }))

vi.mock("./GroupTaskMemberPanel", () => ({
  default: ({ canEditAssignment, employeeOptions }) => (
    <div>
      GroupTaskMemberPanel canEditAssignment:{String(canEditAssignment)}
      <span data-testid="people">{employeeOptions.map((o) => o.label).join(", ")}</span>
    </div>
  ),
}))

vi.mock("@/components/ChecklistTaskRenderer", () => ({
  default: ({ disabled, description, onInlineCheck, syncKey }) => (
    <div>
      ChecklistTaskRenderer disabled:{String(disabled)}
      <span data-testid="shown">{JSON.stringify(description)}</span>
      <span data-testid="sync-key">{syncKey}</span>
      <button
        onClick={() => {
          globalThis.__lastSave = onInlineCheck('"ticked"')
        }}
      >
        tick
      </button>
    </div>
  ),
}))

const creator = { id: "creator-1", name: "Creator" }

const member = (overrides = {}) => ({
  id: "member-1",
  employee_id: "creator-1",
  employee: { name: "Creator" },
  status: "PENDING",
  task_description: "Do the sub-task",
  checklist: [{ text: "Step 1", checked: false }],
  attachments: [],
  ...overrides,
})

const task = (overrides = {}) => ({
  id: "gtask-1",
  title: "Quarterly Audit",
  description: "Audit everything",
  created_by: "creator-1",
  creator: { name: "Creator" },
  status: "ACTIVE",
  members: [member()],
  ...overrides,
})

function renderModal(props = {}) {
  return renderWithProviders(
    <GroupTaskDetailModal
      isOpen
      onClose={vi.fn()}
      task={task()}
      currentUserId={creator.id}
      onDelete={vi.fn()}
      onUpdateTask={vi.fn()}
      isSuperAdmin={false}
      isHr={false}
      employees={[creator]}
      {...props}
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  meetingRequestService.liveGroupTaskActivity.mockResolvedValue(null)
  activitySettingsService.get.mockResolvedValue(DEFAULT_ACTIVITY_SETTINGS)
})

describe("GroupTaskDetailModal read-only gating", () => {
  it("still lets a cancelled group task's chat launcher work", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.getByTitle("Open Conversation in Chat Modal")).toBeInTheDocument()
  })

  it("shows a banner explaining the task is cancelled", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.getAllByText(/cancelled/i).length).toBeGreaterThan(0)
  })

  it("says why a cancelled group task was cancelled", () => {
    renderModal({ task: task({ status: "CANCELLED", cancel_reason: "Cancelled: superseded by a fresh start." }) })

    expect(screen.getByText(/superseded by a fresh start/)).toBeInTheDocument()
  })

  it("dates a held group task from when it was held", () => {
    renderModal({ task: task({ status: "ON_HOLD", held_at: "2026-09-03T02:00:00Z" }) })

    expect(screen.getByText(/Held since Sep 3/)).toBeInTheDocument()
  })

  it("disables ticking a member's checklist on a cancelled task", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.getByText("ChecklistTaskRenderer disabled:true")).toBeInTheDocument()
  })

  it("hides Add Member on a cancelled task even for the creator", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.queryByText("Add member")).not.toBeInTheDocument()
  })

  it("hides Edit/Remove Member controls on a cancelled task even for the creator", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.queryByTitle("Edit Assignment")).not.toBeInTheDocument()
    expect(screen.queryByTitle("Remove Member")).not.toBeInTheDocument()
  })

  it("hides the Delete Task button on a cancelled task for the creator", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.queryByTitle("Delete Task")).not.toBeInTheDocument()
  })

  it("hides the Edit Task button on a cancelled task for the creator", () => {
    renderModal({ task: task({ status: "CANCELLED" }) })

    expect(screen.queryByTitle("Edit Task")).not.toBeInTheDocument()
  })

  it("offers Super Admins as new members, and leaves out who is already on the task", () => {
    const boss = { id: "boss-1", name: "Sam Boss", accessRights: { super_admin: "full" } }
    renderModal({ canManage: true, employees: [creator, boss, { id: "e-2", name: "Ana Reyes" }] })

    fireEvent.click(screen.getByText("Add member"))

    expect(screen.getByTestId("people")).toHaveTextContent("Ana Reyes, Sam Boss")
  })

  it("leaves an ACTIVE group task fully interactive for the creator (regression guard)", () => {
    renderModal({ task: task({ status: "ACTIVE" }), canManage: true })

    expect(screen.getByText("ChecklistTaskRenderer disabled:false")).toBeInTheDocument()
    expect(screen.getByText("Add member")).toBeInTheDocument()
    expect(screen.getByTitle("Delete Task")).toBeInTheDocument()
    expect(screen.getByTitle("Edit Task")).toBeInTheDocument()
    expect(screen.queryByText(/cancelled/i)).not.toBeInTheDocument()
  })

  it("hides edit, add-member and delete controls from a non-manager creator (#656)", () => {
    renderModal({ task: task({ status: "ACTIVE" }) })

    expect(screen.queryByText("Add member")).not.toBeInTheDocument()
    expect(screen.queryByTitle("Delete Task")).not.toBeInTheDocument()
    expect(screen.queryByTitle("Edit Task")).not.toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal who can rate", () => {
  it("lets the creator rate a task that has no evaluator", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION", evaluator_id: null }) })

    expect(screen.getByTitle("Rate")).toBeInTheDocument()
  })

  it("hands rating to the evaluator, not the creator, on a Stage Action task", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION", evaluator_id: "deal-owner-1" }) })

    expect(screen.queryByTitle("Rate")).not.toBeInTheDocument()
  })

  it("shows the Rate button to the evaluator", () => {
    renderModal({
      task: task({ status: "AWAITING_EVALUATION", evaluator_id: "deal-owner-1" }),
      currentUserId: "deal-owner-1",
    })

    expect(screen.getByTitle("Rate")).toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal awaiting evaluation", () => {
  it("does not offer Rate while members are still working, since a rating is only taken once it waits for the evaluator", () => {
    renderModal({ task: task({ status: "ACTIVE", evaluator_id: null }) })

    expect(screen.queryByTitle("Rate")).not.toBeInTheDocument()
    expect(screen.queryByTitle("Resubmit")).not.toBeInTheDocument()
  })

  it("does not offer Rate on a task HR sent back to its members", () => {
    renderModal({ task: task({ status: "ACTIVE", hr_remarks: "Recount aisle B" }) })

    expect(screen.queryByTitle("Resubmit")).not.toBeInTheDocument()
  })

  it("lets the evaluator rate a task that is waiting for them", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION" }) })

    expect(screen.getByTitle("Rate")).toBeInTheDocument()
  })

  it("names the status on the badge", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION" }) })

    expect(screen.getByText("AWAITING EVALUATION")).toBeInTheDocument()
  })

  it("offers Resubmit when HR sent a waiting task back", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION", hr_remarks: "Recount aisle B" }) })

    expect(screen.getByTitle("Resubmit")).toBeInTheDocument()
  })

  it("lets the creator send an active task to evaluation by hand", () => {
    const onSendToEvaluation = vi.fn()
    renderModal({ task: task(), onSendToEvaluation })

    screen.getByRole("button", { name: "Send to evaluation" }).click()

    expect(onSendToEvaluation).toHaveBeenCalled()
  })

  it("does not offer it once the task is already waiting", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION" }), onSendToEvaluation: vi.fn() })

    expect(screen.queryByRole("button", { name: "Send to evaluation" })).not.toBeInTheDocument()
  })

  it("does not offer it to someone who only works on the task", () => {
    renderModal({
      task: task({ created_by: "someone-else", evaluator_id: "deal-owner-1" }),
      onSendToEvaluation: vi.fn(),
    })

    expect(screen.queryByRole("button", { name: "Send to evaluation" })).not.toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal who evaluates", () => {
  const evaluatorRow = () => screen.getByText("Evaluated by").parentElement
  const people = [
    { id: "creator-1", name: "Creator" },
    { id: "deal-owner-1", name: "Deal Owner Dan" },
  ]

  it("names the evaluator at the top", () => {
    renderModal({
      task: task({ evaluator_id: "deal-owner-1", evaluator: { name: "Deal Owner Dan" } }),
      employees: people,
      isHead: false,
      onChangeEvaluator: undefined,
    })

    expect(screen.getByText("Evaluated by")).toBeInTheDocument()
    expect(screen.getByText("Deal Owner Dan")).toBeInTheDocument()
  })

  it("names the creator as the evaluator when the task has none", () => {
    renderModal({ task: task({ evaluator_id: null }), onChangeEvaluator: undefined })

    expect(screen.getByText("Evaluated by").nextSibling).toHaveTextContent("Creator")
  })

  it("lets the creator change the evaluator", () => {
    renderModal({ task: task({ evaluator_id: null }), employees: people, onChangeEvaluator: vi.fn() })

    expect(within(evaluatorRow()).getByRole("button")).toBeInTheDocument()
  })

  it("lets a head, who did not create the task, change the evaluator", () => {
    renderModal({
      task: task({ evaluator_id: null }),
      currentUserId: "head-1",
      isHead: true,
      employees: people,
      onChangeEvaluator: vi.fn(),
    })

    expect(within(evaluatorRow()).getByRole("button")).toBeInTheDocument()
  })

  it("does not let an ordinary member change the evaluator", () => {
    renderModal({
      task: task({ evaluator_id: null }),
      currentUserId: "member-9",
      isHead: false,
      employees: people,
      onChangeEvaluator: vi.fn(),
    })

    expect(within(evaluatorRow()).queryByRole("button")).not.toBeInTheDocument()
    expect(screen.getByText("Evaluated by").nextSibling).toHaveTextContent("Creator")
  })
})

describe("GroupTaskDetailModal who can rate", () => {
  it("lets the creator rate a task that has no evaluator", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION", evaluator_id: null }) })

    expect(screen.getByTitle("Rate")).toBeInTheDocument()
  })

  it("hands rating to the evaluator, not the creator, on a Stage Action task", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION", evaluator_id: "deal-owner-1" }) })

    expect(screen.queryByTitle("Rate")).not.toBeInTheDocument()
  })

  it("shows the Rate button to the evaluator", () => {
    renderModal({
      task: task({ status: "AWAITING_EVALUATION", evaluator_id: "deal-owner-1" }),
      currentUserId: "deal-owner-1",
    })

    expect(screen.getByTitle("Rate")).toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal awaiting evaluation", () => {
  it("lets the evaluator rate a task that is waiting for them", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION" }) })

    expect(screen.getByTitle("Rate")).toBeInTheDocument()
  })

  it("names the status on the badge", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION" }) })

    expect(screen.getByText("AWAITING EVALUATION")).toBeInTheDocument()
  })

  it("offers Resubmit when HR sent a waiting task back", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION", hr_remarks: "Recount aisle B" }) })

    expect(screen.getByTitle("Resubmit")).toBeInTheDocument()
  })

  it("lets the creator send an active task to evaluation by hand", () => {
    const onSendToEvaluation = vi.fn()
    renderModal({ task: task(), onSendToEvaluation })

    screen.getByRole("button", { name: "Send to evaluation" }).click()

    expect(onSendToEvaluation).toHaveBeenCalled()
  })

  it("does not offer it once the task is already waiting", () => {
    renderModal({ task: task({ status: "AWAITING_EVALUATION" }), onSendToEvaluation: vi.fn() })

    expect(screen.queryByRole("button", { name: "Send to evaluation" })).not.toBeInTheDocument()
  })

  it("does not offer it to someone who only works on the task", () => {
    renderModal({
      task: task({ created_by: "someone-else", evaluator_id: "deal-owner-1" }),
      onSendToEvaluation: vi.fn(),
    })

    expect(screen.queryByRole("button", { name: "Send to evaluation" })).not.toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal who evaluates", () => {
  const evaluatorRow = () => screen.getByText("Evaluated by").parentElement
  const people = [
    { id: "creator-1", name: "Creator" },
    { id: "deal-owner-1", name: "Deal Owner Dan" },
  ]

  it("names the evaluator at the top", () => {
    renderModal({
      task: task({ evaluator_id: "deal-owner-1", evaluator: { name: "Deal Owner Dan" } }),
      employees: people,
      isHead: false,
      onChangeEvaluator: undefined,
    })

    expect(screen.getByText("Evaluated by")).toBeInTheDocument()
    expect(screen.getByText("Deal Owner Dan")).toBeInTheDocument()
  })

  it("names the creator as the evaluator when the task has none", () => {
    renderModal({ task: task({ evaluator_id: null }), onChangeEvaluator: undefined })

    expect(screen.getByText("Evaluated by").nextSibling).toHaveTextContent("Creator")
  })

  it("lets the creator change the evaluator", () => {
    renderModal({ task: task({ evaluator_id: null }), employees: people, onChangeEvaluator: vi.fn() })

    expect(within(evaluatorRow()).getByRole("button")).toBeInTheDocument()
  })

  it("lets a head, who did not create the task, change the evaluator", () => {
    renderModal({
      task: task({ evaluator_id: null }),
      currentUserId: "head-1",
      isHead: true,
      employees: people,
      onChangeEvaluator: vi.fn(),
    })

    expect(within(evaluatorRow()).getByRole("button")).toBeInTheDocument()
  })

  it("does not let an ordinary member change the evaluator", () => {
    renderModal({
      task: task({ evaluator_id: null }),
      currentUserId: "member-9",
      isHead: false,
      employees: people,
      onChangeEvaluator: vi.fn(),
    })

    expect(within(evaluatorRow()).queryByRole("button")).not.toBeInTheDocument()
    expect(screen.getByText("Evaluated by").nextSibling).toHaveTextContent("Creator")
  })
})

describe("GroupTaskDetailModal checklist tick", () => {
  // The renderer shows the tick and queues the saves (see useSyncedChecklist);
  // the modal hands it a per-member queue and a save that reports failure.
  it("gives each member's checklist its own save queue", () => {
    renderModal()
    expect(screen.getByTestId("sync-key").textContent).toMatch(/^member:/)
  })

  it("tells the person and rejects when the save fails, so the tick goes back", async () => {
    groupTaskService.updateMemberChecklist.mockImplementationOnce(() =>
      Promise.reject(new Error("Save failed")),
    )
    renderModal()
    fireEvent.click(screen.getByText("tick"))
    await expect(globalThis.__lastSave).rejects.toThrow("Save failed")
    expect(toast.error).toHaveBeenCalledWith("Save failed")
  })
})

describe("GroupTaskDetailModal Calendar button (#1250)", () => {
  it("offers Add to Calendar, and opens the form filled from the Group Task", async () => {
    renderModal({ task: task({ start_date: "2031-03-20", due_date: "2031-03-25T00:00:00" }) })
    fireEvent.click(await screen.findByRole("button", { name: /Add to Calendar/ }))
    const sent = JSON.parse(screen.getByTestId("activity-form").textContent)
    expect(sent).toMatchObject({ id: "gtask-1", title: "Quarterly Audit", memberIds: ["creator-1"], startDate: "2031-03-20", dueDate: "2031-03-25" })
  })

  it("reads Open in Calendar once a live Activity exists, and opens its next day that has not ended", async () => {
    meetingRequestService.liveGroupTaskActivity.mockResolvedValue({
      id: "req-1",
      days: [
        { id: "day-1", starts_at: "2001-03-10T01:00:00Z", ends_at: "2001-03-10T02:00:00Z" },
        { id: "day-2", starts_at: "2999-03-12T01:00:00Z", ends_at: "2999-03-12T02:00:00Z" },
      ],
    })
    renderModal()
    fireEvent.click(await screen.findByRole("button", { name: /Open in Calendar/ }))
    expect(mockNavigate).toHaveBeenCalledWith("/calendar?entry=meeting:day-2")
    expect(screen.queryByRole("button", { name: /Add to Calendar/ })).not.toBeInTheDocument()
  })

  it("shows nothing when the type is off or the Group Task is Cancelled", async () => {
    const off = { ...DEFAULT_ACTIVITY_SETTINGS, types: { ...DEFAULT_ACTIVITY_SETTINGS.types, GROUP_TASK: { ...DEFAULT_ACTIVITY_SETTINGS.types.GROUP_TASK, active: false } } }
    activitySettingsService.get.mockResolvedValue(off)
    const { unmount } = renderModal()
    await waitFor(() => expect(meetingRequestService.liveGroupTaskActivity).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole("button", { name: /Calendar/ })).not.toBeInTheDocument())
    unmount()
    activitySettingsService.get.mockResolvedValue(DEFAULT_ACTIVITY_SETTINGS)
    renderModal({ task: task({ status: "CANCELLED" }) })
    await waitFor(() => expect(meetingRequestService.liveGroupTaskActivity).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole("button", { name: /Calendar/ })).not.toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal cancelling with a Calendar entry (#1254)", () => {
  const live = { id: "act-1", status: "APPROVED", days: [] }
  const clickDelete = async () => {
    renderModal({ onDelete: onDeleteSpy, canManage: true })
    await screen.findByTitle("Delete Task")
    await waitFor(() => expect(meetingRequestService.liveGroupTaskActivity).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 50))
    fireEvent.click(screen.getByTitle("Delete Task"))
  }
  const onDeleteSpy = vi.fn()
  beforeEach(() => onDeleteSpy.mockClear())

  it("offers the tick, ticked, when the Group Task has a live Activity, and passes it on", async () => {
    meetingRequestService.liveGroupTaskActivity.mockResolvedValue(live)
    await clickDelete()
    const box = await screen.findByRole("checkbox")
    expect(box).toBeChecked()
    fireEvent.click(screen.getByRole("button", { name: "Confirm Deletion" }))
    expect(onDeleteSpy).toHaveBeenCalledWith({ cancelActivity: true })
  })

  it("leaves the Activity when the tick is removed", async () => {
    meetingRequestService.liveGroupTaskActivity.mockResolvedValue(live)
    await clickDelete()
    fireEvent.click(await screen.findByRole("checkbox"))
    fireEvent.click(screen.getByRole("button", { name: "Confirm Deletion" }))
    expect(onDeleteSpy).toHaveBeenCalledWith({ cancelActivity: false })
  })

  it("does not show the box when there is no live Activity", async () => {
    await clickDelete()
    await waitFor(() => expect(namedToast.custom).toHaveBeenCalled())
    expect(screen.queryByText(/Also cancel its Calendar entry/)).not.toBeInTheDocument()
  })
})

describe("GroupTaskDetailModal editing the due date", () => {
  const timed = () =>
    task({ start_date: "2026-12-01", due_date: "2026-12-05T09:00:00Z" })

  it("leaves the due date out of the save when only the title changed", async () => {
    const onUpdateTask = vi.fn().mockResolvedValue(undefined)
    renderModal({ task: timed(), canManage: true, onUpdateTask })

    fireEvent.click(screen.getByTitle("Edit Task"))
    fireEvent.change(screen.getByPlaceholderText("Task Title"), { target: { value: "Renamed" } })
    fireEvent.click(screen.getByText("Save changes"))

    await waitFor(() => expect(onUpdateTask).toHaveBeenCalled())
    const sent = onUpdateTask.mock.calls[0][0]
    expect(sent.title).toBe("Renamed")
    expect("dueDate" in sent).toBe(false)
  })

  it("keeps the Manila time of day when the due date is changed", async () => {
    const onUpdateTask = vi.fn().mockResolvedValue(undefined)
    renderModal({ task: timed(), canManage: true, onUpdateTask })

    fireEvent.click(screen.getByTitle("Edit Task"))
    const dateBox = document.querySelector('input[type="date"][value="2026-12-05"]')
    fireEvent.change(dateBox, { target: { value: "2026-12-07" } })
    fireEvent.click(screen.getByText("Save changes"))

    await waitFor(() => expect(onUpdateTask).toHaveBeenCalled())
    expect(onUpdateTask.mock.calls[0][0].dueDate).toBe("2026-12-07T17:00:00+08:00")
  })
})
