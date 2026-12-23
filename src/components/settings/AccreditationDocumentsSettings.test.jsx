import { describe, it, expect, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { accreditationSettingsService } from "@/services/accreditationSettingsService"
import AccreditationDocumentsSettings from "./AccreditationDocumentsSettings"

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }))

const both = ["supplier", "construction_supplier"]
const seed = () =>
  db.seed("accreditation_document_types", [
    { key: "mayors_permit", label: "Mayor's Permit", group_no: 1, asked_of: both, required_for: both, expires: true, sort: 20, active: true },
    { key: "business_registration", label: "DTI or SEC registration", group_no: 1, asked_of: both, required_for: both, expires: false, sort: 10, active: true },
    { key: "bank_certificate", label: "Bank certificate", group_no: 2, asked_of: both, required_for: both, expires: false, sort: 90, active: true },
    { key: "crif_check", label: "CRIF check", group_no: 3, asked_of: both, required_for: [], expires: false, staff_only: true, has_result: true, sort: 150, active: true },
  ])

const paper = async (label) => (await accreditationSettingsService.listTypes()).find((t) => t.label === label)
const rows = () => screen.findAllByTestId("accreditation-type-row")
const open = (props) => {
  seed()
  renderWithProviders(<AccreditationDocumentsSettings {...props} />)
  return setupUser()
}
const pick = async (user, name, option) => {
  await user.click(await screen.findByRole("combobox", { name }))
  await user.click(await screen.findByRole("option", { name: option }))
}

describe("Accreditation Documents in Purchasing settings", () => {
  it("lists one group's papers in order, and the other groups on their own tabs", async () => {
    const user = open()

    expect((await rows()).map((r) => r.textContent)).toEqual([
      expect.stringContaining("DTI or SEC registration"),
      expect.stringContaining("Mayor's Permit"),
    ])

    await user.click(screen.getByRole("tab", { name: "Tax & Financial" }))

    expect((await rows()).map((r) => r.textContent)).toEqual([expect.stringContaining("Bank certificate")])
  })

  it("adds a paper to the group being shown, asked of Construction Suppliers only", async () => {
    const user = open()

    await user.type(await screen.findByLabelText("New paper"), "Contractor licence")
    await pick(user, "New paper: Supplier", "Not asked")
    await pick(user, "New paper: Construction Supplier", "Required")
    await user.click(screen.getByRole("button", { name: "Add" }))

    await waitFor(async () => expect(await paper("Contractor licence")).toMatchObject({
      group_no: 1, asked_of: ["construction_supplier"], required_for: ["construction_supplier"], active: true,
    }))
    expect(await rows()).toHaveLength(3)
  })

  it("makes a paper optional for one kind without touching the other", async () => {
    const user = open()

    await pick(user, "Mayor's Permit: Construction Supplier", "Optional")

    await waitFor(async () => expect(await paper("Mayor's Permit")).toMatchObject({
      asked_of: both, required_for: ["supplier"],
    }))
  })

  it("renames a paper", async () => {
    const user = open()

    await user.click(await screen.findByRole("button", { name: "Rename Mayor's Permit" }))
    const name = await screen.findByLabelText("Name")
    await user.clear(name)
    await user.type(name, "Business permit")
    await user.click(screen.getByRole("button", { name: "Rename" }))

    await waitFor(async () => expect((await paper("Business permit"))?.sort).toBe(20))
  })

  it("moves a paper up", async () => {
    const user = open()

    await user.click(await screen.findByRole("button", { name: "Move Mayor's Permit up" }))

    await waitFor(async () => expect((await paper("Mayor's Permit")).sort).toBe(10))
    expect((await paper("DTI or SEC registration")).sort).toBe(20)
  })

  it("retires a paper, and it stays on the list", async () => {
    const user = open()

    await user.click(await screen.findByRole("switch", { name: "Mayor's Permit is offered" }))

    await waitFor(async () => expect((await paper("Mayor's Permit")).active).toBe(false))
    expect(await rows()).toHaveLength(2)
  })

  it("moves a paper to another group and sets whether it expires", async () => {
    const user = open()

    await user.click(await screen.findByRole("switch", { name: "DTI or SEC registration has an expiry date" }))
    await waitFor(async () => expect((await paper("DTI or SEC registration")).expires).toBe(true))

    await pick(user, "DTI or SEC registration: group", "Company Profile")
    await waitFor(async () => expect((await paper("DTI or SEC registration")).group_no).toBe(3))
  })

  it("never offers Required for a staff-only paper", async () => {
    const user = open()

    await user.click(await screen.findByRole("tab", { name: "Company Profile" }))
    expect(within((await rows())[0]).getByText("Staff only")).toBeInTheDocument()
    await user.click(screen.getByRole("combobox", { name: "CRIF check: Supplier" }))

    expect(await screen.findByRole("option", { name: "Optional" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "Required" })).not.toBeInTheDocument()
  })

  const WHY = "Only a Super Admin can move a paper into or out of Tax & Financial."

  it("lets only a Super Admin move a paper out of Tax & Financial, and says why on hover", async () => {
    const user = open()

    await user.click(await screen.findByRole("tab", { name: "Tax & Financial" }))

    const group = await screen.findByRole("combobox", { name: "Bank certificate: group" })
    expect(group).toBeDisabled()
    expect(screen.queryByText(WHY)).not.toBeInTheDocument()
    await user.hover(group.parentElement)
    expect(await screen.findByText(WHY)).toBeInTheDocument()
  })

  it("does not let Purchasing move a paper into Tax & Financial", async () => {
    const user = open()

    await user.click(await screen.findByRole("combobox", { name: "Mayor's Permit: group" }))

    expect(await screen.findByRole("option", { name: "Tax & Financial" })).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByRole("option", { name: "Company Profile" })).not.toHaveAttribute("aria-disabled", "true")
  })

  it("lets a Super Admin move a paper out of Tax & Financial", async () => {
    const user = open({ accessRights: { super_admin: "full" } })

    await user.click(await screen.findByRole("tab", { name: "Tax & Financial" }))
    await pick(user, "Bank certificate: group", "Legal & Business")

    await waitFor(async () => expect((await paper("Bank certificate")).group_no).toBe(1))
  })
})
