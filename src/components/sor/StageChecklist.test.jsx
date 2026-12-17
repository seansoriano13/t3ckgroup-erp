/**
 * Deal Owner visibility (ticket 6, .scratch/stage-gate-engine/issues/06-deal-
 * owner-visibility.md) — what a Stage owes, shown before a move is tried,
 * not discovered one refusal at a time.
 *
 * `opportunityService` is mocked wholesale
 * — per-kind evaluation already has its own coverage in stageGate.test.js and
 * opportunityService.test.js; what this file protects is what the Deal Owner
 * actually sees and can do: which items still block, who satisfied what, and
 * that ticking a tickbox is the one action this read-only list still takes.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "../../test/support"
import StageChecklist from "./StageChecklist"
import { opportunityService } from "../../services/opportunityService"
import { employeeGroupService } from "../../services/employeeGroupService"
import { CONDITION_STATUS } from "../../constants/stageGate"

const OPPORTUNITY = { id: "opp-1", status: "PROPOSAL_SUBMITTED" }
const EMPLOYEES = [{ id: "emp-1", name: "Ana Reyes" }]

vi.mock("../../services/opportunityService", () => ({
  opportunityService: {
    getStageChecklist: vi.fn(async () => []),
    satisfyCondition: vi.fn(async () => ({})),
    getCurrentStageVisitId: vi.fn(async () => null),
    getPreviousStageVisitId: vi.fn(async () => null),
    getNotes: vi.fn(async () => []),
    addMember: vi.fn(async () => ({})),
    addNote: vi.fn(async () => ({})),
    isChecklistWritableField: vi.fn(() => true),
  },
}))

vi.mock("../../services/employeeGroupService", () => ({
  employeeGroupService: {
    list: vi.fn(async () => []),
  },
}))

vi.mock("react-hot-toast", () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), custom: vi.fn() })
  return { default: toast, toast }
})

vi.mock("../ui/CustomToast", () => ({
  // The real confirmActionToast renders its confirm button inside a
  // toast.custom(...) callback that needs a live <Toaster/> portal — nothing
  // here mounts one. Skipping straight to onConfirm tests what this
  // component is responsible for (wiring the tick to satisfyCondition),
  // not the generic confirm-toast widget.
  confirmActionToast: (_title, _description, _confirmText, _tone, onConfirm) => onConfirm(),
}))

const item = (overrides = {}) => ({
  condition: {
    id: "req-1",
    kind: "field",
    label: "Contact person on file",
    is_required: true,
    sort_order: 0,
  },
  status: CONDITION_STATUS.UNSATISFIED,
  satisfiedBy: null,
  satisfiedAt: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
})

// Issue #885 — the box must never claim "clear" before the conditions (and the
// Stage Fields the header counts) have loaded, and must agree with the header.
describe("while the Stage's conditions are still loading", () => {
  it("renders no clear wording, only a checking state", async () => {
    opportunityService.getStageChecklist.mockReturnValue(new Promise(() => {}))
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByText("Checking what this stage owes…")).toBeInTheDocument()
    expect(screen.queryByText("Nothing blocks this stage.")).not.toBeInTheDocument()
    expect(screen.queryByText(/Stage requirements met/)).not.toBeInTheDocument()
  })

  it("waits for the Stage Fields before claiming nothing blocks", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([])
    renderWithProviders(
      <StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" blockersPending />,
    )

    expect(await screen.findByText("Checking what this stage owes…")).toBeInTheDocument()
    expect(screen.queryByText("Nothing blocks this stage.")).not.toBeInTheDocument()
  })
})

describe("a required Stage Field that is still empty", () => {
  it("is named as blocking, so the box does not say nothing blocks", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([])
    renderWithProviders(
      <StageChecklist
        opportunity={OPPORTUNITY}
        employees={EMPLOYEES}
        actorId="emp-1"
        missingRequiredStageFields={[{ label: "Brochure From Client" }, { label: "Project GS" }]}
      />,
    )

    expect(
      await screen.findByText("Still needed before this stage can move: Brochure From Client, Project GS."),
    ).toBeInTheDocument()
    expect(screen.queryByText("Nothing blocks this stage.")).not.toBeInTheDocument()
  })

  it("keeps the all-met message off while a field is still missing", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ status: CONDITION_STATUS.SATISFIED, satisfiedBy: null, satisfiedAt: null }),
    ])
    renderWithProviders(
      <StageChecklist
        opportunity={OPPORTUNITY}
        employees={EMPLOYEES}
        actorId="emp-1"
        missingRequiredStageFields={[{ label: "Expected Award Date" }]}
      />,
    )

    await screen.findByText("Satisfied.")
    expect(screen.queryByText(/Stage requirements met/)).not.toBeInTheDocument()
  })
})

describe("a satisfied Attachment condition", () => {
  it("lists its files, each a link that opens in a new tab", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({
        condition: { id: "att-1", kind: "attachment", label: "Signed quotation", is_required: true, sort_order: 0 },
        status: CONDITION_STATUS.SATISFIED,
        satisfiedBy: "emp-1",
        satisfiedAt: "2026-09-28T11:36:30.000Z",
        files: [{ url: "https://res.cloudinary.test/quote.pdf", name: "Quote.pdf" }],
      }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    const link = await screen.findByRole("link", { name: "Quote.pdf" })
    expect(link).toHaveAttribute("href", "https://res.cloudinary.test/quote.pdf")
    expect(link).toHaveAttribute("target", "_blank")
  })

  it("lists no files when it has none", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ condition: { id: "att-1", kind: "attachment", label: "Signed quotation", is_required: true, sort_order: 0 }, status: CONDITION_STATUS.SATISFIED }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)
    await screen.findByText("Satisfied.")
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })
})

describe("nothing configured", () => {
  it("says nothing blocks the stage when the current Stage has no conditions", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByText("Nothing blocks this stage.")).toBeInTheDocument()
  })
})

describe("what's outstanding", () => {
  it("names an unsatisfied required item", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([item()])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByText("Contact person on file")).toBeInTheDocument()
    expect(screen.getByText(/not yet satisfied/i)).toBeInTheDocument()
  })

  it("marks an optional item as optional rather than implying it blocks", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ condition: { ...item().condition, is_required: false } }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByText("Optional")).toBeInTheDocument()
  })

  it("does not say an optional item is not yet satisfied (#900)", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ condition: { ...item().condition, is_required: false } }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByText("Optional. Not needed to move on.")).toBeInTheDocument()
    expect(screen.queryByText(/not yet satisfied/i)).not.toBeInTheDocument()
  })
})

// Issue #900 — a single-line field on the record saves when Enter is pressed, as the Canvass offers do.
describe("a single-line field on the record saves on Enter", () => {
  const fieldCondition = {
    id: "f-1",
    kind: "field",
    label: "Contact person",
    is_required: true,
    sort_order: 0,
    config: { column: "contact_person" },
  }

  it("saves the typed value on Enter", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([item({ condition: fieldCondition })])
    const onSaveField = vi.fn(async () => {})
    renderWithProviders(
      <StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" onSaveField={onSaveField} />,
    )
    const user = setupUser()

    await user.type(await screen.findByLabelText("Contact person"), "Ana Reyes{Enter}")

    await waitFor(() => expect(onSaveField).toHaveBeenCalledWith("contact_person", "Ana Reyes"))
  })

  it("does nothing on Enter while the field is empty", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([item({ condition: fieldCondition })])
    const onSaveField = vi.fn(async () => {})
    renderWithProviders(
      <StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" onSaveField={onSaveField} />,
    )
    const user = setupUser()

    await user.click(await screen.findByLabelText("Contact person"))
    await user.keyboard("{Enter}")

    expect(onSaveField).not.toHaveBeenCalled()
  })
})

describe("what the stage owes count (A22)", () => {
  it("counts only required items, not the ones labelled Optional", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item(),
      item({ condition: { ...item().condition, id: "opt-1", label: "Contract", is_required: false } }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await screen.findByText("Contract")
    expect(screen.getByText("0 of 1")).toBeInTheDocument()
  })
})

describe("Costing settled (#272)", () => {
  const costing = (overrides = {}) =>
    item({
      condition: { id: "cs-1", kind: "costing_settled", label: "Costing settled", is_required: true, sort_order: 0 },
      ...overrides,
    })

  it("lists which checks fail, in plain words", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      costing({
        detail: {
          failing: ["missing_final_offer", "evaluation_not_approved", "bid_not_go"],
          messages: [
            "2 Tender Lines have no Final Offer.",
            "The Evaluation of Specification is not approved.",
            "There is no Bid Decision yet.",
          ],
        },
      }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    const list = await screen.findByRole("list", { name: "Costing settled: what is missing" })
    expect(list).toHaveTextContent("2 Tender Lines have no Final Offer.")
    expect(list).toHaveTextContent("The Evaluation of Specification is not approved.")
    expect(list).toHaveTextContent("There is no Bid Decision yet.")
  })

  it("lists nothing once it is met", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([costing({ status: CONDITION_STATUS.SATISFIED })])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect((await screen.findAllByText("Costing settled")).length).toBeGreaterThan(0)
    expect(screen.queryByRole("list", { name: /what is missing/ })).not.toBeInTheDocument()
  })
})

describe("Goods checked shows its basis", () => {
  const goods = (overrides = {}) =>
    item({
      condition: { id: "gc-1", kind: "goods_checked", label: "Goods checked", is_required: true, sort_order: 0 },
      ...overrides,
    })

  it("names each Transmittal and its state while it is unmet", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      goods({
        detail: {
          failing: ["slips_not_closed"],
          messages: ["1 Transmittal naming this SOR is not Closed yet."],
          basis: [
            { number: "TG03-581", state: "Closed" },
            { number: "TG03-590", state: "Waiting on Technical" },
          ],
        },
      }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    const basis = await screen.findByRole("list", { name: "Goods checked: based on" })
    expect(basis).toHaveTextContent("TG03-581 · Closed")
    expect(basis).toHaveTextContent("TG03-590 · Waiting on Technical")
  })

  it("still names them once it is met", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      goods({
        status: CONDITION_STATUS.SATISFIED,
        detail: { failing: [], messages: [], basis: [{ number: "TG03-581", state: "Closed" }] },
      }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByRole("list", { name: "Goods checked: based on" })).toHaveTextContent("TG03-581 · Closed")
  })
})

describe("who satisfied what and when", () => {
  it("shows the satisfier's name and date on a satisfied item", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({
        condition: { ...item().condition, kind: "attachment", label: "Notice of Award" },
        status: CONDITION_STATUS.SATISFIED,
        satisfiedBy: "emp-1",
        satisfiedAt: "2026-03-01T00:00:00.000Z",
      }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await screen.findByText("Notice of Award")
    expect(screen.getByText(/satisfied by ana reyes/i)).toBeInTheDocument()
  })

  it("still shows a satisfied field with no attributed satisfier, rather than a blank", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ status: CONDITION_STATUS.SATISFIED, satisfiedBy: null, satisfiedAt: null }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    expect(await screen.findByText("Satisfied.")).toBeInTheDocument()
  })
})

describe("tickbox — the one item this list can also act on", () => {
  it("lets an unsatisfied tickbox be certified from here", async () => {
    const user = setupUser()
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ condition: { ...item().condition, kind: "tickbox", label: "Bid documents checked" } }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await user.click(await screen.findByRole("button", { name: /certify bid documents checked/i }))

    await waitFor(() =>
      expect(opportunityService.satisfyCondition).toHaveBeenCalledWith("opp-1", "req-1", "emp-1"),
    )
  })

  it("does not offer a tick control for a kind that satisfies itself", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([item()]) // kind: "field"
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await screen.findByText("Contact person on file")
    expect(screen.queryByRole("button", { name: /certify/i })).toBeNull()
  })

  it("does not offer a tick control once already satisfied", async () => {
    opportunityService.getStageChecklist.mockResolvedValue([
      item({
        condition: { ...item().condition, kind: "tickbox", label: "Bid documents checked" },
        status: CONDITION_STATUS.SATISFIED,
        satisfiedBy: "emp-1",
      }),
    ])
    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await screen.findByText("Bid documents checked")
    expect(screen.queryByRole("button", { name: /certify/i })).toBeNull()
  })
})

// Optional Action decisions (issue #204 Part 2) and Stage Fields (issue
// #203) used to render at the bottom of this list; issue #299 moved both
// out to the Now tab, which now orders every Stage-Visit panel itself. The
// Decider card is covered in PendingActionDecisions.test.jsx, and the Stage
// Fields form (rendering, and saving to the current visit) in
// modal/NowTab.test.jsx.

describe("attachment — pick an existing SOR file (issue #203, story 13)", () => {
  it("offers picking a file already on the SOR, stamped the same as an upload", async () => {
    const user = setupUser()
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ condition: { ...item().condition, kind: "attachment", label: "Notice of Award", config: {} } }),
    ])
    opportunityService.getNotes.mockResolvedValue([
      { metadata: { attachments: [{ url: "https://files/x.pdf", name: "Award.pdf", type: "pdf" }] } },
    ])
    opportunityService.getCurrentStageVisitId.mockResolvedValue("visit-1")

    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await screen.findByText("Notice of Award")
    await user.click(screen.getByRole("button", { name: /Pick existing file/i }))
    await user.click(await screen.findByRole("button", { name: "Award.pdf" }))

    await waitFor(() =>
      expect(opportunityService.addNote).toHaveBeenCalledWith(
        "opp-1",
        "emp-1",
        "Attached document: Notice of Award",
        [
          expect.objectContaining({
            url: "https://files/x.pdf",
            conditionId: "req-1",
            stageVisitId: "visit-1",
          }),
        ],
      ),
    )
  })
})

describe("attachment — a picked file is not listed twice", () => {
  it("lists a file once even when a pick already linked it into a second note", async () => {
    const user = setupUser()
    opportunityService.getStageChecklist.mockResolvedValue([
      item({ condition: { ...item().condition, kind: "attachment", label: "Notice of Award", config: {} } }),
    ])
    const file = { url: "https://files/x.pdf", name: "Award.pdf", type: "pdf" }
    opportunityService.getNotes.mockResolvedValue([
      { metadata: { attachments: [file] } },
      // what a previous pick leaves behind: same file, stamped for a condition
      { metadata: { attachments: [{ ...file, linked: true, conditionId: "req-1", stageVisitId: "visit-1" }] } },
    ])

    renderWithProviders(<StageChecklist opportunity={OPPORTUNITY} employees={EMPLOYEES} actorId="emp-1" />)

    await screen.findByText("Notice of Award")
    await user.click(screen.getByRole("button", { name: /Pick existing file/i }))

    expect(await screen.findAllByRole("button", { name: "Award.pdf" })).toHaveLength(1)
  })
})

describe("assignment — who narrows the dropdown (issue #203, story 17)", () => {
  const TEAM_EMPLOYEES = [
    { id: "emp-1", name: "Ana Reyes" },
    { id: "emp-2", name: "Rey Santos" },
  ]

  it("offers only people who resolve into the condition's who", async () => {
    const user = setupUser()
    opportunityService.getStageChecklist.mockResolvedValue([
      item({
        condition: {
          ...item().condition,
          kind: "assignment",
          label: "Purchasing officer assigned",
          config: { who: [{ type: "group", id: "grp-1" }] },
        },
      }),
    ])
    employeeGroupService.list.mockResolvedValue([{ id: "grp-1", memberIds: ["emp-2"] }])

    renderWithProviders(
      <StageChecklist opportunity={OPPORTUNITY} employees={TEAM_EMPLOYEES} actorId="emp-1" />,
    )

    await user.click(await screen.findByText("Assign..."))

    expect(await screen.findByRole("button", { name: "Rey Santos" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Ana Reyes" })).toBeNull()
  })

  it("keeps the full list for a legacy department-only condition (no who configured)", async () => {
    const user = setupUser()
    opportunityService.getStageChecklist.mockResolvedValue([
      item({
        condition: {
          ...item().condition,
          kind: "assignment",
          label: "Someone from Purchasing",
          config: { department: "Purchasing" },
        },
      }),
    ])

    renderWithProviders(
      <StageChecklist opportunity={OPPORTUNITY} employees={TEAM_EMPLOYEES} actorId="emp-1" />,
    )

    await user.click(await screen.findByText(/Assign Purchasing\.\.\./i))

    expect(await screen.findByRole("button", { name: "Ana Reyes" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Rey Santos" })).toBeInTheDocument()
  })
})
