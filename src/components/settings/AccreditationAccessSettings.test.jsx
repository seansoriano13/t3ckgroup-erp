import { describe, it, expect, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { accreditationSettingsService } from "@/services/accreditationSettingsService"
import AccreditationAccessSettings from "./AccreditationAccessSettings"

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }))

const row = (group_no, role, can_open, can_review) => ({ group_no, role, can_open, can_review })
const seed = () =>
  db.seed("accreditation_group_access", [
    row(1, "purchasing", true, true), row(1, "finance", true, false),
    row(2, "purchasing", false, false), row(2, "finance", true, true),
    row(3, "purchasing", true, true), row(3, "finance", true, false),
  ])

const access = async (group, role) =>
  (await accreditationSettingsService.listAccess()).find((a) => a.group_no === group && a.role === role)
const box = (what, role, group) => screen.findByRole("switch", { name: `${role} ${what} ${group}` })
const open = () => {
  seed()
  renderWithProviders(<AccreditationAccessSettings />)
  return setupUser()
}
const TAX = "Tax & Financial Documents"

describe("Accreditation group access in Purchasing settings", () => {
  it("shows who opens and reviews each group", async () => {
    open()

    expect(await box("opens", "Purchasing", TAX)).not.toBeChecked()
    expect(await box("reviews", "Finance", TAX)).toBeChecked()
    expect(screen.queryByTestId("accreditation-no-reviewer")).not.toBeInTheDocument()
  })

  it("lets a role that is made a reviewer open the group too", async () => {
    const user = open()

    await user.click(await box("reviews", "Purchasing", TAX))

    await waitFor(async () => expect(await access(2, "purchasing")).toMatchObject({ can_open: true, can_review: true }))
  })

  it("stops a role reviewing a group it can no longer open", async () => {
    const user = open()

    await user.click(await box("opens", "Finance", TAX))

    await waitFor(async () => expect(await access(2, "finance")).toMatchObject({ can_open: false, can_review: false }))
  })

  it("warns, without blocking, when no role reviews a group", async () => {
    const user = open()

    await user.click(await box("reviews", "Finance", TAX))

    expect(await screen.findByTestId("accreditation-no-reviewer")).toHaveTextContent(TAX)
    expect((await access(2, "finance")).can_review).toBe(false)
  })
})
