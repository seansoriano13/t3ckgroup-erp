import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"

import AllApprovalsPage from "@/pages/approvals/all"
import MeetingApprovalsPage from "@/pages/approvals/meetings"
import { renderWithProviders, setupUser } from "@/test/support"
import { stubRpc } from "@/test/msw/server"
import { makeHrEmployee } from "@/test/factories"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

/**
 * Activities in the Approval Center (#1515, spec #1508): once the type is Live, HR sees them on the All page and
 * on the Activities page (the same page narrowed), and approves from the row or declines and returns from the
 * panel with a reason. What the engine enforces is proven in the policy tier.
 */

const ID = "22222222-2222-4222-8222-222222222222"
let answers

const stubActivities = ({ mode = "live" } = {}) => {
  answers = []
  stubRpc("approval_mode", (args) => (args.p_type === "activity" ? mode : "off"))
  stubRpc("approval_waiting_for_me", (args) => {
    if (mode !== "live" || (args?.p_type && args.p_type !== "activity")) return []
    return [
      {
        approval_id: "approval-2",
        type_key: "activity",
        type_label: "Activity",
        record_id: ID,
        step_key: "hr",
        step_word: "HR",
        ref: "12 Jan 2027",
        title: "Quarterly planning",
        person_id: "emp-2",
        person_name: "Ben Diaz",
        opened_at: new Date(Date.now() - 3600_000).toISOString(),
      },
    ]
  })
  stubRpc("approval_for_record", () => ({
    approval_id: "approval-2",
    type: "activity",
    mode,
    round: 1,
    state: "waiting",
    current_step: 1,
    steps: [{ key: "hr", position: 1, word: "HR", answers: ["approved", "declined", "returned"], people_needed: 1 }],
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
        <Route path="/approvals/meetings" element={<MeetingApprovalsPage />} />
      </Routes>
    </MemoryRouter>,
  )

beforeEach(() => {
  auth.user = makeHrEmployee({ name: "HR Officer" })
})

describe("Activities in the Approval Center", () => {
  it("lists a waiting Activity on the All page and approves it from the row", async () => {
    stubActivities()
    renderAt("/approvals/all")
    expect(await screen.findByText("Quarterly planning")).toBeInTheDocument()
    expect(screen.getByText("Ben Diaz")).toBeInTheDocument()
    await setupUser().click(screen.getByRole("button", { name: "Approve Quarterly planning" }))
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(answers[0]).toMatchObject({ p_type: "activity", p_record: ID, p_step: "hr", p_answer: "approved", p_reason: null })
  })

  it("the Activities page is the same page narrowed once the type is Live", async () => {
    stubActivities()
    renderAt("/approvals/meetings")
    expect(await screen.findByText("Quarterly planning")).toBeInTheDocument()
  })

  it("the panel keeps Decline and Return disabled until a reason is written, then returns it", async () => {
    stubActivities()
    renderAt("/approvals/all")
    const user = setupUser()
    await user.click(await screen.findByText("Quarterly planning"))
    const ret = await screen.findByRole("button", { name: "Return" })
    expect(ret).toBeDisabled()
    expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled()
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Shorten it")
    await user.click(screen.getByRole("button", { name: "Return" }))
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(answers[0]).toMatchObject({ p_type: "activity", p_answer: "returned", p_reason: "Shorten it" })
  })

  it("shows nothing for Activities while the type is Off", async () => {
    stubActivities({ mode: "off" })
    renderAt("/approvals/all")
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument()
    expect(screen.queryByText("Quarterly planning")).not.toBeInTheDocument()
  })
})
