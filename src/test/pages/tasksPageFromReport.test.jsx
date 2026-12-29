import { screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router"

import TasksPage from "@/pages/tasks/index.jsx"
import { renderWithProviders } from "@/test/support"
import { makeCategory, makeEmployee, makeHead, makeHrEmployee, makeTask } from "@/test/factories"

/**
 * A line or a count of the Accomplishment Report opens All Tasks through its
 * address. The list must hold the tasks that were counted, and only those.
 */

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const renderAt = (address) =>
  renderWithProviders(
    <MemoryRouter initialEntries={[address]}>
      <TasksPage />
    </MemoryRouter>,
  )

const inMonth = "2026-12-10T09:00:00+08:00"
const passed = "2026-12-11T17:00:00+08:00"

describe("TasksPage opened from the Accomplishment Report", () => {
  let category

  beforeEach(() => {
    localStorage.clear()
    category = makeCategory({ category_id: "IT-01" })
  })

  const task = (owner, description, o) =>
    makeTask({ logged_by: owner.id, category_id: category.category_id, task_description: description, created_at: inMonth, status: "INCOMPLETE", ...o })

  it("shows HR one team's overdue tasks of the report's month", async () => {
    const hr = makeHrEmployee()
    authUser = { ...hr, accessRights: { hr: "full" } }
    const picker = makeEmployee({ name: "Ware Houser", department: "OPERATIONS", sub_department: "WAREHOUSE" })
    const driver = makeEmployee({ name: "Dee River", department: "OPERATIONS", sub_department: "DRIVERS" })
    task(picker, "Count the pallets", { end_at: passed })
    task(picker, "Label the shelves")
    task(picker, "Sweep last month", { end_at: passed, created_at: "2026-11-10T09:00:00+08:00" })
    task(driver, "Wash the truck", { end_at: passed })

    renderAt("/tasks?report=2026-12-01_2027-01-01&status=OVERDUE&department=OPERATIONS&subDepartment=WAREHOUSE")

    expect(await screen.findByText(/Count the pallets/)).toBeInTheDocument()
    expect(screen.queryByText(/Label the shelves/)).toBeNull()
    expect(screen.queryByText(/Sweep last month/)).toBeNull()
    expect(screen.queryByText(/Wash the truck/)).toBeNull()
  })

  it("opens the usual list for a cut-off address, instead of an error", async () => {
    const hr = makeHrEmployee()
    authUser = { ...hr, accessRights: { hr: "full" } }
    renderAt("/tasks?report=2026-12-01")
    expect((await screen.findAllByText("My Tasks")).length).toBeGreaterThan(0)
  })

  it("leaves a head's own tasks out, as the report does", async () => {
    const head = makeHead({ department: "IT" })
    authUser = { ...head, isHead: true }
    const staff = makeEmployee({ name: "Staff One", department: "IT" })
    task(staff, "Patch the server", { status: "AWAITING APPROVAL" })
    task(head, "Plan the budget", { status: "AWAITING APPROVAL" })

    renderAt("/tasks?report=2026-12-01_2027-01-01&status=AWAITING+APPROVAL")

    expect(await screen.findByText(/Patch the server/)).toBeInTheDocument()
    expect(screen.queryByText(/Plan the budget/)).toBeNull()
  })
})
