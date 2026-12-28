import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithProviders } from "../../test/support"
import LostTryAgain from "./LostTryAgain"
import MarkLostButton from "./MarkLostButton"
import { opportunityService } from "../../services/opportunityService"

vi.mock("../../services/opportunityService", () => ({
  opportunityService: {
    getTryAgainCard: vi.fn(),
    setTryAgain: vi.fn(),
    closeForGood: vi.fn(),
    reopen: vi.fn(),
    markLost: vi.fn(),
  },
}))
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }))

const CARD = {
  tryAgainOn: "2027-03-05",
  reasonCode: "NO_BUDGET",
  note: "Budget moved",
  canWrite: true,
  stages: [{ name: "Quoting", enteredAt: "2026-05-02T01:00:00Z" }],
  tasksDone: 2,
}
const show = (card) => {
  opportunityService.getTryAgainCard.mockResolvedValue(card)
  renderWithProviders(<LostTryAgain opportunity={{ id: "opp-1" }} fallback={<p>fallback</p>} />)
}
const button = (name) => screen.getByRole("button", { name })

describe("a Lost SOR's card (#1985)", () => {
  beforeEach(() => vi.clearAllMocks())

  it("says why, the note, the work done and the day", async () => {
    show(CARD)
    expect(await screen.findByText("No budget / not approved: Budget moved")).toBeInTheDocument()
    expect(screen.getByText("Quoting")).toBeInTheDocument()
    expect(screen.getByText("2 finished tasks")).toBeInTheDocument()
    expect(screen.getByText("Mar 5, 2027")).toBeInTheDocument()
  })

  it("Remind me later saves a new day", async () => {
    show(CARD)
    await userEvent.click(await screen.findByRole("button", { name: "Remind me later" }))
    expect(button("Save day")).toBeDisabled()
    expect(screen.queryByRole("radio", { name: "Don't ask" })).toBeNull()
    await userEvent.click(screen.getByRole("radio", { name: "3 months" }))
    await userEvent.click(button("Save day"))
    await waitFor(() => expect(opportunityService.setTryAgain).toHaveBeenCalledWith("opp-1", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)))
  })

  it("Close for good asks first", async () => {
    show(CARD)
    await userEvent.click(await screen.findByRole("button", { name: "Close for good" }))
    expect(opportunityService.closeForGood).not.toHaveBeenCalled()
    await userEvent.click(screen.getAllByRole("button", { name: "Close for good" }).at(-1))
    await waitFor(() => expect(opportunityService.closeForGood).toHaveBeenCalledWith("opp-1"))
  })

  it("offers Set a day when there is none, and nothing to someone who may not act", async () => {
    show({ ...CARD, tryAgainOn: null })
    expect(await screen.findByRole("button", { name: "Set a day" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Close for good" })).toBeNull()
  })

  it("has no buttons for a reader", async () => {
    show({ ...CARD, canWrite: false })
    await screen.findByText("Quoting")
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("shows the fallback on an SOR that is not Lost", async () => {
    show(null)
    await waitFor(() => expect(opportunityService.getTryAgainCard).toHaveBeenCalled())
    expect(screen.getByText("fallback")).toBeInTheDocument()
  })
})

describe("Mark as Lost with a day (#1985)", () => {
  beforeEach(() => vi.clearAllMocks())

  it("sends the picked day", async () => {
    opportunityService.markLost.mockResolvedValue({ id: "opp-1" })
    renderWithProviders(<MarkLostButton opportunity={{ id: "opp-1" }} lostStages={[]} />)
    await userEvent.click(button("Mark as Lost"))
    await userEvent.click(screen.getByRole("radio", { name: "No budget / not approved" }))
    await userEvent.click(screen.getByRole("radio", { name: "6 months" }))
    await userEvent.click(screen.getAllByRole("button", { name: "Mark as Lost" }).at(-1))
    await waitFor(() =>
      expect(opportunityService.markLost).toHaveBeenCalledWith("opp-1", "NO_BUDGET", null, null, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)),
    )
  })
})
