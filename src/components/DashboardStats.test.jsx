/**
 * The Accomplishment Report summary: one bar and one count per status, so the
 * counts add up to the total and no count is shown twice.
 */
import { screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import DashboardStats from "./DashboardStats.jsx"
import { renderWithProviders } from "@/test/support"
import { makeEmployee, makeTask } from "@/test/factories"

const mockUser = vi.hoisted(() => ({ current: null }))
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false }),
}))
vi.mock("../context/AuthContext.jsx", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false }),
}))

const range = { mode: "MONTHLY", startDate: "2026-12-01", endDate: "2027-01-01", label: "Dec 2026" }
const at = "2026-12-10T09:00:00+08:00"
const past = "2026-12-11T17:00:00+08:00"
const future = "2099-01-01T17:00:00+08:00"

const countOf = async (label) => {
  const dt = await screen.findByText(label, { selector: "dt span" })
  return within(dt.closest("dt").parentElement).getAllByRole("definition")[0].textContent
}

function seedTeam(head) {
  const staff = makeEmployee({ name: "Staff One", department: "ADMIN", sub_department: "ADMIN" })
  const t = (o) => makeTask({ logged_by: staff.id, created_at: at, reported_to: head.id, ...o })
  t({ status: "INCOMPLETE" })
  t({ status: "INCOMPLETE", end_at: future })
  t({ status: "INCOMPLETE", end_at: past })
  t({ status: "AWAITING APPROVAL", end_at: past })
  t({ status: "NOT APPROVED", end_at: past })
  t({ status: "COMPLETED", end_at: past, hr_verified: false })
  t({ status: "COMPLETED", end_at: past, hr_verified: true })
  t({ status: "COMPLETED", end_at: past, hr_verified: true })
}

const renderStats = () =>
  renderWithProviders(
    <MemoryRouter>
      <DashboardStats selectedRange={range} />
    </MemoryRouter>,
  )

describe("DashboardStats", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00+08:00") })
    return () => vi.useRealTimers()
  })

  it("HR: every task is counted once, so the counts add up to the total", async () => {
    const hr = makeEmployee({ name: "Hana HR", department: "ADMIN", sub_department: "HR", is_hr: true })
    mockUser.current = { ...hr, isHr: true }
    seedTeam(hr)

    renderStats()

    expect(await screen.findByText(/tasks · Dec 2026/)).toHaveTextContent("8 tasks · Dec 2026")
    // An unsubmitted task whose end time is still ahead used to be counted nowhere.
    expect(await countOf("Incomplete")).toBe("2")
    expect(await countOf("Overdue")).toBe("1")
    expect(await countOf("Awaiting approval")).toBe("1")
    expect(await countOf("Returned")).toBe("1")
    expect(await countOf("Pending HR")).toBe("1")
    expect(await countOf("HR verified")).toBe("2")
    expect(screen.queryByText("All tasks")).toBeNull()
  })

  it("Head: HR verified counts only tasks HR verified, not every completed one", async () => {
    const head = makeEmployee({ name: "Hugo Head", department: "ADMIN", sub_department: "ADMIN", is_head: true })
    mockUser.current = { ...head, isHead: true }
    seedTeam(head)

    renderStats()

    expect(await screen.findByText(/tasks · Dec 2026/)).toHaveTextContent("8 tasks · Dec 2026")
    expect(await countOf("Pending HR")).toBe("1")
    expect(await countOf("HR verified")).toBe("2")
  })
})
