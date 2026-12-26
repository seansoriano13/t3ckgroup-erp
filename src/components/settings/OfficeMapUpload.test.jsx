/** #1816: Settings > Facilities > Office map, and each area's room. Rooms and layouts are invented. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import toast from "react-hot-toast"
import { chooseOption, renderWithProviders, setupUser } from "@/test/support"
import { db, insertRow } from "@/test/db/store"
import { makeHrEmployee } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"
import { stubFacilitiesRpc } from "@/test/stubs/facilitiesRpc"
import FacilityAreaManager from "./FacilityAreaManager"
import OfficeMapUpload from "./OfficeMapUpload"

vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

const room = (key, name) => ({ key, name, x: 0, y: 0, w: 5, h: 5, label: [2, 2] })
const layout = (...rooms) => ({ version: 1, rooms })
const named = (name) => db.rows("facility_areas").find((a) => a.name === name)
const file = (floors) => new File([JSON.stringify({ floors })], "map.json", { type: "application/json" })

beforeEach(() => {
  stubFacilitiesRpc({ actorId: makeHrEmployee({ name: "Hera HR" }).id })
  insertRow("facility_areas", { name: "Room A", sort_order: 1, floor: 1 })
  insertRow("facility_areas", { name: "Room B", sort_order: 2 })
})

const upload = async (user, floors) => {
  await screen.findByRole("button", { name: "Choose file" })
  await user.upload(document.querySelector('input[type="file"]'), file(floors))
}

describe("the Office map upload", () => {
  it("saves each floor, ties areas to rooms of the same name and says which rooms have none", async () => {
    const user = setupUser()
    renderWithProviders(<OfficeMapUpload />)
    await upload(user, { 1: layout(room("a", "room a"), room("v", "Room Vacant")), 2: layout(room("b", "Room B")) })

    await waitFor(() => expect(named("Room B")).toMatchObject({ floor: 2, map_room: "b" }))
    expect(named("Room A")).toMatchObject({ floor: 1, map_room: "a" })
    expect(db.rows("facility_maps").map((m) => m.floor)).toEqual([1, 2])

    const missing = await screen.findByRole("list", { name: "Rooms with no area" })
    await waitFor(() => expect(within(missing).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1st floor: Room Vacant"]))
    expect(toast.success).toHaveBeenCalledWith("Office map saved.")
  })

  it("says why a file was refused", async () => {
    const user = setupUser()
    renderWithProviders(<OfficeMapUpload />)
    await upload(user, {})
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That is not an office map file."))

    stubRpc("facility_map_save", () => {
      throw Object.assign(new Error("That is not an office map layout."), { code: "22023" })
    })
    await upload(user, { 1: layout(room("a", "Room A")) })
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That is not an office map layout."))
    expect(named("Room A").map_room ?? null).toBeNull()
  })
})

describe("Room on the map", () => {
  it("offers the free rooms of the area's floor, and clears the room when the floor changes", async () => {
    insertRow("facility_maps", { floor: 1, layout: layout(room("a", "Room One"), room("t", "Room Two")) })
    insertRow("facility_areas", { name: "Room C", sort_order: 3, floor: 1, map_room: "t" })
    const user = setupUser()
    renderWithProviders(<FacilityAreaManager />)

    const select = () => screen.getByRole("combobox", { name: "Room on the map of Room A" })
    await screen.findByRole("combobox", { name: "Room on the map of Room A" })
    // No floor, no rooms to pick.
    expect(screen.queryByRole("combobox", { name: "Room on the map of Room B" })).not.toBeInTheDocument()

    await user.click(select())
    expect((await screen.findByRole("option", { name: "Room Two (Room C)" }))).toHaveAttribute("aria-disabled", "true")
    await user.keyboard("{Escape}")
    await chooseOption(user, select(), "Room One")
    await waitFor(() => expect(named("Room A").map_room).toBe("a"))

    const floor = screen.getByLabelText("Floor of Room A")
    await user.clear(floor)
    await user.type(floor, "2")
    await user.tab()
    await waitFor(() => expect(named("Room A")).toMatchObject({ floor: 2, map_room: null }))
  })
})
