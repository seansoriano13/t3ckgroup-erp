import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { renderWithProviders } from "../../test/support"
import RetentionList from "./RetentionList"
import { retentionService } from "../../services/retentionService"

vi.mock("../../services/retentionService", () => ({
  retentionService: { listToCollect: vi.fn(), listMine: vi.fn(), getForSor: vi.fn() },
}))
vi.mock("../../services/employeeService", () => ({ employeeService: { getAllEmployees: vi.fn(async () => []) } }))

const MINE = { opportunity_id: "opp-1", sales_reference: "S00001", project_title: "Rope kits", release_date: "2031-06-30", can_open: false }
const SOR = { releaseDate: "2031-06-30", collector: { id: "me", name: "Sam Reyes" }, open: true, canWrite: false, canCollect: true }

describe("a named person's retention money (#1986)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    retentionService.listMine.mockResolvedValue([MINE])
    retentionService.getForSor.mockResolvedValue(SOR)
  })

  it("opens their row in a slide-over where they can mark it, with no amount and no way into the SOR", async () => {
    renderWithProviders(
      <MemoryRouter>
        <RetentionList />
      </MemoryRouter>,
    )
    await userEvent.click(await screen.findByTestId("retention-row"))
    expect(await screen.findByRole("button", { name: "Mark collected" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Open SOR" })).toBeNull()
    expect(screen.queryByText("Still to come")).toBeNull()
    expect(retentionService.listToCollect).not.toHaveBeenCalled()
  })
})
