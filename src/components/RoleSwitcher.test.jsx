import { screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithProviders, setupUser } from "@/test/support"
import { makeEmployee } from "@/test/factories"
import { db } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import RoleSwitcher from "./RoleSwitcher"

const mockUser = vi.hoisted(() => ({ current: null }))
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: mockUser.current }) }))

/** The staging role switcher (#1853): department and Head on the row, HR and Super Admin through Access Groups. */
describe("RoleSwitcher", () => {
  let asked

  beforeEach(() => {
    asked = []
    stubRpc("access_simulate", (args) => {
      asked.push(args)
      return null
    })
    mockUser.current = makeEmployee({ name: "Sim", department: "OPERATIONS", is_role_simulator: true, accessRights: { hr: "full" } })
    // Applying ends in a reload, which jsdom cannot do.
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  const open = async () => {
    const user = setupUser()
    renderWithProviders(<RoleSwitcher />)
    await user.click(screen.getByRole("button", { name: /Simulating/ }))
    return user
  }

  it("asks the access engine for the HR and Super Admin picked, and keeps what they had", async () => {
    const user = await open()
    await user.click(screen.getByRole("button", { name: "Update Configuration" }))

    await waitFor(() => expect(asked).toEqual([{ p_hr: true, p_super_admin: false }]))
  })

  it("Reset makes them a Super Admin, HR and a Head again", async () => {
    const user = await open()
    await user.click(screen.getByRole("button", { name: "Reset" }))

    await waitFor(() => expect(asked).toEqual([{ p_hr: true, p_super_admin: true }]))
    expect(db.rows("employees").find((e) => e.id === mockUser.current.id).is_head).toBe(true)
  })

  it("is not there for anybody else", () => {
    mockUser.current = makeEmployee({ accessRights: { super_admin: "full" } })
    renderWithProviders(<RoleSwitcher />)
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })
})
