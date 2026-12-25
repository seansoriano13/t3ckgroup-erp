/**
 * The Accomplishment Report summary: one bar and one count per status, so the
 * counts add up to the total and no count is shown twice.
 */
import { screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import DashboardStats from "./DashboardStats.jsx"
import NeedsMeToday from "./NeedsMeToday.jsx"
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
    const hr = makeEmployee({ name: "Hana HR", department: "ADMIN", sub_department: "HR", accessRights: { hr: "full" } })
    mockUser.current = { ...hr, accessRights: { hr: "full" } }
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

// The headline is what waits on this person now, from any month: the same
// number as the Needs me today strip above it and the sidebar badge.
describe("DashboardStats headline", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00+08:00") })
    return () => vi.useRealTimers()
  })

  const headline = async (label) => {
    const p = await screen.findByText(label, { selector: "p" })
    return p.nextElementSibling.textContent
  }

  it("Head: counts tasks from earlier months and from other departments that report to them", async () => {
    const head = makeEmployee({ name: "Sales Head", department: "SALES", is_head: true })
    const own = makeEmployee({ name: "Sales Rep", department: "SALES" })
    const other = makeEmployee({ name: "Ops Staff", department: "OPERATIONS" })
    mockUser.current = { ...head, isHead: true }
    // Waiting since October, so outside the picked month.
    makeTask({ logged_by: own.id, reported_to: head.id, status: "AWAITING APPROVAL", created_at: "2026-10-05T09:00:00+08:00" })
    // This month, from someone in another department who reports to this head.
    makeTask({ logged_by: other.id, reported_to: head.id, status: "AWAITING APPROVAL", created_at: at })
    // Waiting on another head: not this head's.
    const otherHead = makeEmployee({ name: "Ops Head", department: "OPERATIONS", is_head: true })
    makeTask({ logged_by: other.id, reported_to: otherHead.id, status: "AWAITING APPROVAL", created_at: at })

    renderWithProviders(
      <MemoryRouter>
        <NeedsMeToday />
        <DashboardStats selectedRange={range} />
      </MemoryRouter>,
    )

    expect(await headline("Waiting on you")).toBe("2")
    // The strip above it shows the same number.
    const strip = await screen.findByTestId("needs-me-taskApprovals")
    expect(strip).toHaveTextContent(/^2/)
  })

  it("HR: counts graded tasks waiting to be verified from earlier months", async () => {
    const hr = makeEmployee({ name: "Hana HR", department: "ADMIN", sub_department: "HR", accessRights: { hr: "full" } })
    const head = makeEmployee({ name: "Hugo Head", department: "ADMIN", is_head: true })
    const staff = makeEmployee({ name: "Staff One", department: "ADMIN" })
    mockUser.current = { ...hr, accessRights: { hr: "full" } }
    makeTask({ logged_by: staff.id, reported_to: head.id, status: "COMPLETED", hr_verified: false, evaluated_by: head.id, created_at: "2026-09-10T09:00:00+08:00" })
    makeTask({ logged_by: staff.id, reported_to: head.id, status: "COMPLETED", hr_verified: false, evaluated_by: head.id, created_at: at })
    makeTask({ logged_by: staff.id, reported_to: head.id, status: "COMPLETED", hr_verified: true, evaluated_by: head.id, created_at: at })

    renderStats()

    expect(await headline("Waiting on HR")).toBe("2")
  })
})

// A Super Admin's own tasks never counted. That went by the department's name until it became Executive (#1851).
describe("DashboardStats and Super Admins", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00+08:00") })
    return () => vi.useRealTimers()
  })

  it("leaves out the tasks of a Super Admin in Executive", async () => {
    const hr = makeEmployee({ name: "Hana HR", department: "ADMIN", sub_department: "HR", accessRights: { hr: "full" } })
    mockUser.current = { ...hr, accessRights: { hr: "full" } }
    seedTeam(hr)
    const boss = makeEmployee({ name: "Boss", department: "EXECUTIVE", role: "PRESIDENT", accessRights: { super_admin: "full" } })
    makeTask({ logged_by: boss.id, created_at: at, reported_to: hr.id, status: "INCOMPLETE" })

    renderStats()

    expect(await countOf("Incomplete")).toBe("2")
  })
})
