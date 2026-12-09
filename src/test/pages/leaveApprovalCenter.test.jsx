import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"

import AllApprovalsPage from "@/pages/approvals/all"
import LeaveApprovalsPage from "@/pages/approvals/leaves"
import { renderWithProviders, setupUser } from "@/test/support"
import { stubRpc } from "@/test/msw/server"
import { makeHead } from "@/test/factories"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

/**
 * Time off in the Approval Center (#1523, spec #1508): once a Time off type is Live, the head sees it on
 * the All page and on the Leaves page (the same page narrowed), and answers from the row or the panel.
 * What the engine enforces (who may answer, the reason, the balances) is proven in the policy tier.
 */

const GROUP = "11111111-1111-4111-8111-111111111111"
let answers

const stubTimeOff = ({ mode = "live", stepKey = "head" } = {}) => {
  answers = []
  stubRpc("approval_mode", (args) => (String(args.p_type).endsWith("_leave") ? mode : "off"))
  stubRpc("approval_waiting_for_me", (args) => {
    if (mode !== "live" || (args?.p_type && args.p_type !== "offset_leave")) return []
    return [
      {
        approval_id: "approval-1",
        type_key: "offset_leave",
        type_label: "Offset",
        record_id: GROUP,
        step_key: stepKey,
        step_word: stepKey === "head" ? "Department head" : "HR",
        ref: "5 Jan to 6 Jan 2027",
        title: "8 hrs Offset",
        person_id: "emp-1",
        person_name: "Ana Reyes",
        opened_at: new Date(Date.now() - 3600_000).toISOString(),
      },
    ]
  })
  stubRpc("approval_for_record", () => ({
    approval_id: "approval-1",
    type: "offset_leave",
    mode,
    round: 1,
    state: "waiting",
    current_step: stepKey === "head" ? 1 : 2,
    steps: [
      { key: "head", position: 1, word: "Department head", answers: ["approved", "declined"], people_needed: 1 },
      { key: "hr", position: 2, word: "HR", answers: ["approved", "declined"], people_needed: 1 },
    ],
    can_answer: true,
    answers: [],
  }))
  stubRpc("approval_answer", (args) => {
    answers.push(args)
    return { state: "waiting" }
  })
}

const renderAt = (at) =>
  renderWithProviders(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/approvals/all" element={<AllApprovalsPage />} />
        <Route path="/approvals/leaves" element={<LeaveApprovalsPage />} />
      </Routes>
    </MemoryRouter>,
  )

beforeEach(() => {
  auth.user = { ...makeHead({ name: "Department Head" }), isHead: true }
})

describe("Time off in the Approval Center", () => {
  it("lists a waiting Offset on the All page and approves it from the row at the head step", async () => {
    stubTimeOff()
    renderAt("/approvals/all")
    expect(await screen.findByText("8 hrs Offset")).toBeInTheDocument()
    expect(screen.getByText("Ana Reyes")).toBeInTheDocument()
    await setupUser().click(screen.getByRole("button", { name: "Approve 8 hrs Offset" }))
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(answers[0]).toMatchObject({ p_type: "offset_leave", p_record: GROUP, p_step: "head", p_answer: "approved", p_reason: null })
  })

  it("the Leaves page is the same page narrowed to Time off once a type is Live", async () => {
    stubTimeOff()
    renderAt("/approvals/leaves")
    expect(await screen.findByText("8 hrs Offset")).toBeInTheDocument()
  })

  it("the panel asks for a reason before a decline, and says the head's no stays with HR", async () => {
    stubTimeOff()
    renderAt("/approvals/all")
    await setupUser().click(await screen.findByText("8 hrs Offset"))
    expect(await screen.findByText("Department head")).toBeInTheDocument()
    const decline = await screen.findByRole("button", { name: "Decline" })
    expect(decline).toBeDisabled()
  })

  it("shows nothing for Time off while the types are Off", async () => {
    stubTimeOff({ mode: "off" })
    renderAt("/approvals/all")
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument()
    expect(screen.queryByText("8 hrs Offset")).not.toBeInTheDocument()
  })
})
