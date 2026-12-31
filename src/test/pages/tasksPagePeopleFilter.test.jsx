import { screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router"

import TasksPage from "@/pages/tasks/index.jsx"
import { renderWithProviders, setupUser } from "@/test/support"
import { makeHead, makeSuperAdmin } from "@/test/factories"

/** The Tasks page's person filters list everyone who can be given work (utils/assignablePeople.js). */
let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

describe("TasksPage — person filters", () => {
  beforeEach(() => {
    localStorage.clear()
    const head = makeHead({ name: "Ina Head", department: "IT" })
    makeSuperAdmin({ name: "Sam Boss", department: "IT" })
    authUser = { ...head }
  })

  it("offers a Super Admin as the person a task is reported to", async () => {
    const user = setupUser()
    renderWithProviders(
      <MemoryRouter>
        <TasksPage />
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole("button", { name: /^Filters/, hidden: true }))
    await user.click(await screen.findByText("Reported to: everyone"))

    expect(await screen.findByText("Sam Boss")).toBeInTheDocument()
  })
})
