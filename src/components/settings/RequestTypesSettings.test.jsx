import { describe, it, expect, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { requestTypeService } from "@/services/requestTypeService"
import RequestTypesSettings from "./RequestTypesSettings"

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }))

const seed = () =>
  db.seed("purchase_request_types", [
    { key: "project", label: "Project", sort: 10, active: true },
    { key: "direct", label: "Direct", sort: 20, active: true },
  ])

describe("Request types in Purchasing settings", () => {
  it("lists the types in order, with Project marked as the SOR type", async () => {
    seed()
    renderWithProviders(<RequestTypesSettings />)

    const rows = await screen.findAllByTestId("request-type-row")

    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("Project"), expect.stringContaining("Direct")])
    expect(within(rows[0]).getByText("SOR requests")).toBeInTheDocument()
  })

  it("adds a type", async () => {
    seed()
    renderWithProviders(<RequestTypesSettings />)
    const user = setupUser()

    await user.type(await screen.findByLabelText("New type"), "Office supplies")
    await user.click(screen.getByRole("button", { name: "Add" }))

    await waitFor(() => expect(screen.getAllByTestId("request-type-row")).toHaveLength(3))
    expect((await requestTypeService.list()).map((t) => t.label)).toEqual(["Project", "Direct", "Office supplies"])
  })

  it("switches a type off, and it stays on the list", async () => {
    seed()
    renderWithProviders(<RequestTypesSettings />)
    const user = setupUser()

    await user.click(await screen.findByRole("switch", { name: "Direct is offered" }))

    await waitFor(async () => expect((await requestTypeService.list()).find((t) => t.label === "Direct").active).toBe(false))
    expect(within(screen.getAllByTestId("request-type-row")[1]).getByText("Direct")).toBeInTheDocument()
  })

  it("gives Project no off switch, but lets it be renamed", async () => {
    seed()
    renderWithProviders(<RequestTypesSettings />)

    await screen.findAllByTestId("request-type-row")

    expect(screen.queryByRole("switch", { name: "Project is offered" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Rename Project" })).toBeInTheDocument()
  })

  it("moves a type up", async () => {
    seed()
    renderWithProviders(<RequestTypesSettings />)
    const user = setupUser()

    await user.click(await screen.findByRole("button", { name: "Move Direct up" }))

    await waitFor(async () => expect((await requestTypeService.list()).map((t) => t.label)).toEqual(["Direct", "Project"]))
  })
})
