import { screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { describe, expect, it, vi } from "vitest"

import TaskDetails from "@/components/TaskDetails"
import { TaskReview } from "@/pages/approvals/_components/TaskReview"
import { taskQueryService } from "@/services/tasks/taskQueryService"
import { taskToItem } from "@/utils/approvalItems.js"
import { makeEmployee, makeHead, makeTask } from "@/test/factories"
import { renderWithProviders, setupUser } from "@/test/support"

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))
vi.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

/**
 * #1855 (spec #782) — a task the app made from Facilities ticks links to its day,
 * in the task window and in the Approval Center's review, and its description is
 * not edited by hand while it is ungraded. Rooms here are invented.
 */
const DESCRIPTION = "Cleaned: Room A.\nNot done: Room B."

function seedDayTask(overrides = {}) {
  const me = makeEmployee({ name: "Ana Reyes" })
  authUser = { id: me.id, name: me.name, accessRights: { super_admin: "full" } }
  return makeTask({ logged_by: me.id, task_description: DESCRIPTION, facility_date: "2026-03-02", ...overrides })
}

const openWindow = async (row, onUpdateTask = vi.fn()) => {
  const task = await taskQueryService.getTaskById(row.id)
  renderWithProviders(
    <MemoryRouter>
      <TaskDetails isOpen onClose={vi.fn()} task={task} onUpdateTask={onUpdateTask} onDeleteTask={vi.fn()} />
    </MemoryRouter>,
  )
}

describe("a task made from Facilities ticks", () => {
  it("links to its day from the task window", async () => {
    await openWindow(seedDayTask())
    expect(await screen.findByRole("button", { name: /See the day in Facilities/ })).toHaveAttribute("href", "/facilities?date=2026-03-02")
  })

  it("keeps the app's description while ungraded, and saves the rest", async () => {
    const onUpdateTask = vi.fn()
    await openWindow(seedDayTask(), onUpdateTask)
    const user = setupUser()
    await user.click(await screen.findByRole("button", { name: /^edit/i }))
    expect(await screen.findByDisplayValue(/Cleaned: Room A\./)).toHaveAttribute("readonly")
    expect(screen.queryByText(/app writes/i)).not.toBeInTheDocument()

    // Save wakes up once something has changed.
    await user.type(screen.getByPlaceholderText(/Brand Awareness/), "Lobby")
    await user.click(screen.getByRole("button", { name: /^save/i }))
    expect(onUpdateTask).toHaveBeenCalledTimes(1)
    expect(onUpdateTask.mock.calls[0][0]).toMatchObject({ projectTitle: "Lobby" })
    expect(onUpdateTask.mock.calls[0][0]).not.toHaveProperty("taskDescription")
  })

  it("lets the description be corrected once graded", async () => {
    await openWindow(seedDayTask({ status: "COMPLETED", grade: 4, evaluated_by: makeHead().id }))
    await setupUser().click(await screen.findByRole("button", { name: /^edit/i }))
    expect(await screen.findByDisplayValue(/Cleaned: Room A\./)).not.toHaveAttribute("readonly")
  })

  it("links to its day from the Approval Center review, and only such a task does", async () => {
    const mine = seedDayTask({ status: "AWAITING APPROVAL" })
    const other = makeTask({ logged_by: mine.logged_by, status: "AWAITING APPROVAL" })
    const tasks = await taskQueryService.getAllTasks()
    const review = (id) =>
      renderWithProviders(
        <MemoryRouter>
          <TaskReview item={taskToItem(tasks.find((t) => t.id === id), "tasks")} currentUserId="reviewer" onProcess={vi.fn()} onDecided={vi.fn()} />
        </MemoryRouter>,
      )
    const first = review(mine.id)
    expect(screen.getByRole("button", { name: /See the day in Facilities/ })).toHaveAttribute("href", "/facilities?date=2026-03-02")
    first.unmount()
    review(other.id)
    expect(screen.queryByRole("button", { name: /See the day in Facilities/ })).not.toBeInTheDocument()
  })
})
