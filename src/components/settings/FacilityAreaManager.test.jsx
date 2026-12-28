/** #1854: Settings > Facilities. Rooms are invented. */
import { describe, expect, it, beforeEach } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { chooseOption, renderWithProviders, setupUser } from "@/test/support"
import { db, insertRow } from "@/test/db/store"
import { makeHrEmployee } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"
import { stubFacilitiesRpc } from "@/test/stubs/facilitiesRpc"
import FacilityAreaManager from "./FacilityAreaManager"

const areas = () => [...db.rows("facility_areas")].sort((a, b) => a.sort_order - b.sort_order)
const named = (name) => areas().find((a) => a.name === name)

describe("FacilityAreaManager", () => {
  beforeEach(() => {
    stubFacilitiesRpc({ actorId: makeHrEmployee({ name: "Hera HR" }).id })
    insertRow("facility_areas", { name: "Room A", sort_order: 1 })
    insertRow("facility_areas", { name: "Room B", sort_order: 2 })
  })

  const open = async () => {
    const user = setupUser()
    renderWithProviders(<FacilityAreaManager />)
    await screen.findByLabelText("Name of Room A")
    return user
  }

  it("adds an area", async () => {
    const user = await open()
    await user.type(screen.getByLabelText("New area name"), "Room C")
    await user.click(screen.getByRole("button", { name: "Add" }))
    expect(await screen.findByLabelText("Name of Room C")).toBeInTheDocument()
    expect(named("Room C").sort_order).toBe(3)
  })

  it("renames, sets the floor and reorders", async () => {
    const user = await open()
    await user.type(screen.getByLabelText("Floor of Room A"), "2")
    await user.tab()
    await waitFor(() => expect(named("Room A").floor).toBe(2))

    const box = await screen.findByLabelText("Name of Room A")
    await user.clear(box)
    await user.type(box, "Room Alpha{Enter}")
    await waitFor(() => expect(named("Room Alpha")?.floor).toBe(2))

    await user.click(await screen.findByRole("button", { name: "Move Room B up" }))
    await waitFor(() => expect(areas().map((a) => a.name)).toEqual(["Room B", "Room Alpha"]))
  })

  it("sets chosen weekdays and goes back to every day", async () => {
    const user = await open()
    const schedule = () => screen.getByRole("combobox", { name: "Schedule of Room A" })
    await chooseOption(user, schedule(), "Chosen weekdays")
    await waitFor(() => expect(named("Room A").weekdays).toEqual([1, 2, 3, 4, 5]))

    const rowA = within(screen.getByRole("listitem", { name: "Room A" }))
    await user.click(await rowA.findByRole("checkbox", { name: "Sat" }))
    await waitFor(() => expect(named("Room A").weekdays).toEqual([1, 2, 3, 4, 5, 6]))

    await chooseOption(user, schedule(), "Every day")
    await waitFor(() => expect(named("Room A").weekdays).toBeNull())
  })

  it("retires an area and restores it", async () => {
    const user = await open()
    const row = () => within(screen.getByRole("listitem", { name: "Room A" }))
    await user.click(row().getByRole("switch", { name: "Room A is on" }))
    await waitFor(() => expect(named("Room A").active).toBe(false))
    await waitFor(() => expect(row().getByText("Off")).toBeInTheDocument())
    await user.click(row().getByRole("switch", { name: "Room A is on" }))
    await waitFor(() => expect(named("Room A").active).toBe(true))
  })

  it("says why a change was refused", async () => {
    stubRpc("facility_area_save", () => {
      throw Object.assign(new Error("There is already an area with that name on that floor."), { code: "23505" })
    })
    const user = await open()
    await user.type(screen.getByLabelText("New area name"), "Room A")
    await user.click(screen.getByRole("button", { name: "Add" }))
    await waitFor(() => expect(screen.getByLabelText("New area name")).toHaveValue("Room A"))
    expect(areas()).toHaveLength(2)
  })
})
