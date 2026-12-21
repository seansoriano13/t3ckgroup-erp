import { screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router"

import TasksPage from "@/pages/tasks/index.jsx"
import { renderWithProviders, setupUser } from "@/test/support"
import { makeCategory, makeEmployee, makeHead, makeTask } from "@/test/factories"

/**
 * The Tasks page loads a period 100 tasks at a time. Filters and search run on
 * what is loaded, so with more than 100 tasks a match outside the first page
 * used to show "No tasks found", and a head's department view showed only the
 * department's share of the company's newest 100.
 */

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

// Within the default period (this year) whatever day the test runs.
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString()

function renderPage() {
  return renderWithProviders(
    <MemoryRouter>
      <TasksPage />
    </MemoryRouter>,
  )
}

describe("TasksPage — more tasks than one page", () => {
  let category

  beforeEach(() => {
    localStorage.clear()
    category = makeCategory({ category_id: "IT-01" })
  })

  it("finds a task older than the newest 100 when searching", async () => {
    const me = makeEmployee({ name: "Ana Reyes", department: "IT" })
    authUser = { id: me.id, department: "IT", is_head: false, is_hr: false, isSuperAdmin: false }
    makeTask({
      logged_by: me.id,
      category_id: category.category_id,
      task_description: "Fix the old printer",
      created_at: minutesAgo(30),
    })
    for (let i = 0; i < 150; i++) {
      makeTask({
        logged_by: me.id,
        category_id: category.category_id,
        task_description: `Routine check ${i}`,
        created_at: minutesAgo(10 - i / 100),
      })
    }
    const user = setupUser()
    renderPage()

    await user.type(await screen.findByPlaceholderText("Search tasks"), "printer")

    expect(await screen.findByText(/Fix the old/)).toBeInTheDocument()
  })

  it("shows a head every task of their department, not only those among the company's newest 100", async () => {
    const head = makeHead({ name: "Head Ito", department: "IT" })
    authUser = { id: head.id, department: "IT", is_head: true, is_hr: false, isSuperAdmin: false }
    const ana = makeEmployee({ name: "Ana Reyes", department: "IT" })
    const sales = makeEmployee({ name: "Sam Sales", department: "SALES" })
    for (const n of [1, 2, 3]) {
      makeTask({
        logged_by: ana.id,
        category_id: category.category_id,
        task_description: `Network job ${n}`,
        created_at: minutesAgo(30 + n),
      })
    }
    for (let i = 0; i < 120; i++) {
      makeTask({
        logged_by: sales.id,
        category_id: category.category_id,
        task_description: `Sales call ${i}`,
        created_at: minutesAgo(10 - i / 100),
      })
    }
    renderPage()

    for (const n of [1, 2, 3]) {
      expect(await screen.findByText(`Network job ${n}`)).toBeInTheDocument()
    }
    expect(screen.queryByText(/Sales call/)).not.toBeInTheDocument()
  })

  it("loads the older tasks after the newest 100", async () => {
    const me = makeEmployee({ name: "Ana Reyes", department: "IT" })
    authUser = { id: me.id, department: "IT", is_head: false, is_hr: false, isSuperAdmin: false }
    for (let i = 0; i < 150; i++) {
      makeTask({
        logged_by: me.id,
        category_id: category.category_id,
        task_description: `Routine check ${i}`,
        created_at: minutesAgo(10 + i),
      })
    }
    const user = setupUser()
    renderPage()
    expect(await screen.findByText("Page 1 of 4")).toBeInTheDocument()

    await user.click(screen.getAllByRole("button", { name: "Load older tasks" })[0])

    expect(await screen.findByText("Page 1 of 6")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Load older tasks" })).not.toBeInTheDocument()
  })
})
