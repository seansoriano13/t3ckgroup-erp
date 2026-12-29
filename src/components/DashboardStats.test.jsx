/**
 * The Accomplishment Report summary: one bar and one count per status, so the
 * counts add up to the total and no count is shown twice.
 */
import { screen, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import DashboardStats from "./DashboardStats.jsx"
import { renderWithProviders, setupUser } from "@/test/support"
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

describe("DashboardStats: What to chase", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00+08:00") })
    return () => vi.useRealTimers()
  })

  const hrUser = () => {
    const hr = makeEmployee({ name: "Hana HR", department: "ADMIN", sub_department: "HR", accessRights: { hr: "full" } })
    mockUser.current = { ...hr, accessRights: { hr: "full" } }
    return hr
  }

  function Address() {
    const { pathname, search } = useLocation()
    return <output data-testid="address">{pathname + search}</output>
  }
  const renderWithAddress = () =>
    renderWithProviders(
      <MemoryRouter>
        <DashboardStats selectedRange={range} />
        <Address />
      </MemoryRouter>,
    )
  const address = () => new URL(screen.getByTestId("address").textContent, "http://x")

  it("HR: a line per team and reason, which opens that team's tasks of the month", async () => {
    hrUser()
    const staff = makeEmployee({ name: "Staff One", department: "OPERATIONS", sub_department: "WAREHOUSE" })
    makeTask({ logged_by: staff.id, status: "AWAITING APPROVAL", created_at: at })
    makeTask({ logged_by: staff.id, status: "AWAITING APPROVAL", created_at: at })
    makeTask({ logged_by: staff.id, status: "INCOMPLETE", end_at: past, created_at: "2026-12-02T09:00:00+08:00" })

    renderWithAddress()

    const lines = within(await screen.findByRole("list")).getAllByRole("button")
    expect(lines[0]).toHaveTextContent("20 days agoWAREHOUSE1 overdue, not submitted")
    expect(lines[1]).toHaveTextContent("12 days agoWAREHOUSE2 waiting on their Head")
    expect(within(lines[1]).getAllByTestId("chase-dot")).toHaveLength(2)
    expect(screen.getByText(/Days are counted from the day each task was logged, Manila time/)).toBeInTheDocument()

    await setupUser().click(lines[0])
    expect(address().pathname).toBe("/tasks")
    expect(Object.fromEntries(address().searchParams)).toEqual({
      report: "2026-12-01_2027-01-01",
      status: "OVERDUE",
      department: "OPERATIONS",
      subDepartment: "WAREHOUSE",
    })
  })

  it("Head: a line per person, and a count opens its list", async () => {
    const head = makeEmployee({ name: "Hugo Head", department: "ADMIN", sub_department: "ADMIN", is_head: true })
    mockUser.current = { ...head, isHead: true }
    seedTeam(head)

    renderWithAddress()

    const lines = within(await screen.findByRole("list")).getAllByRole("button")
    expect(lines[0]).toHaveTextContent("Staff One")
    await setupUser().click(screen.getByRole("button", { name: /HR verified/ }))
    expect(address().searchParams.get("status")).toBe("COMPLETE_VERIFIED")
  })

  it("says there is nothing to chase and still shows the strip", async () => {
    hrUser()
    const staff = makeEmployee({ name: "Staff One", department: "ADMIN" })
    makeTask({ logged_by: staff.id, status: "COMPLETED", hr_verified: true, created_at: at })

    renderStats()

    expect(await screen.findByText("Nothing to chase. No task is overdue or waiting on a Head.")).toBeInTheDocument()
    expect(await countOf("HR verified")).toBe("1")
    // The card above the report shows what waits on the reader; the report no longer repeats it.
    expect(screen.queryByText(/^Waiting on (you|HR)$/)).toBeNull()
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
