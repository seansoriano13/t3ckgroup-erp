import { describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"

import GroupTaskCard from "@/pages/group-tasks/_components/GroupTaskCard"
import { renderWithProviders } from "@/test/support"

vi.mock("@/hooks/useEmployeeAvatarMap", () => ({ useEmployeeAvatarMap: () => new Map() }))

const task = {
  id: "gt-1",
  title: "Year-end inventory",
  status: "ACTIVE",
  created_by: "head-1",
  creator: { name: "Head Ito" },
  members: [
    { id: "m-1", employee_id: "boss-1", status: "PENDING", task_description: "Sign the count", employee: { name: "Sam Boss" } },
  ],
}
const show = (props) =>
  renderWithProviders(
    <MemoryRouter>
      <GroupTaskCard task={task} {...props} />
    </MemoryRouter>,
  )

describe("a group task card, for a Super Admin", () => {
  it("shows their own part when they are a member, beside the group's progress", () => {
    show({ currentUserId: "boss-1", isSuperAdmin: true })

    expect(screen.getByText("My Task")).toBeInTheDocument()
    expect(screen.getByText("Sign the count")).toBeInTheDocument()
    expect(screen.getByText("0 / 1 members done")).toBeInTheDocument()
  })

  it("shows only the progress when they are not on the task", () => {
    show({ currentUserId: "boss-2", isSuperAdmin: true })

    expect(screen.queryByText("My Task")).not.toBeInTheDocument()
    expect(screen.getByText("0 / 1 members done")).toBeInTheDocument()
  })
})
