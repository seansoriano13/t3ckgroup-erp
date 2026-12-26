/**
 * #1816 (spec #782): the office map on the Facilities page. Rooms and layouts are invented, and the
 * three.js part is stubbed: jsdom cannot draw it.
 */
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import FacilitiesPage from "@/pages/facilities/index"
import { renderWithProviders, setupUser } from "@/test/support"
import { db, insertRow } from "@/test/db/store"
import { stubFacilitiesRpc } from "@/test/stubs/facilitiesRpc"
import { makeEmployee } from "@/test/factories"
import { manilaToday } from "@/lib/manilaDate"
import { facilitiesService } from "@/services/facilitiesService"

const mocks = vi.hoisted(() => ({ user: null, webgl: true, models: [] }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }))
vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock("@/utils/officeMap", async (original) => ({ ...(await original()), supportsWebGL: () => mocks.webgl }))
vi.mock("@/components/facilities/officeScene", () => ({
  createOfficeModel: (host, options) => {
    const model = {
      options,
      disposed: false,
      setView: vi.fn(),
      paint: vi.fn(),
      home: vi.fn(),
      zoom: vi.fn(),
      project: () => ({ x: 100, y: 100, w: 200, h: 100, hidden: false }),
      dispose: () => { model.disposed = true },
    }
    mocks.models.push(model)
    return model
  },
}))

const today = manilaToday()
const room = (key, name) => ({ key, name, x: 0, y: 0, w: 5, h: 5, label: [2, 2] })
const layout = (rooms) => ({ version: 1, size: [20, 10], ground: [[0, 0, 20, 10]], walls: [], columns: [], doors: [], dashed: [], rails: [], voids: [], stairs: [], items: [], rooms })

const setScreen = (width) => {
  window.matchMedia = (query) => {
    const min = /min-width: ([\d.]+)px/.exec(query)
    const max = /max-width: ([\d.]+)px/.exec(query)
    const matches = !!(min || max) && (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]))
    return { matches, media: query, addEventListener: () => {}, removeEventListener: () => {} }
  }
}

let ana
const area = (name, extra = {}) =>
  insertRow("facility_areas", { name, sort_order: db.rows("facility_areas").length + 1, created_at: "2020-01-01T00:00:00Z", ...extra })

beforeEach(() => {
  setScreen(1280)
  mocks.webgl = true
  mocks.models.length = 0
  ana = makeEmployee({ name: "Ana Cruz" })
  mocks.user = { ...ana, accessRights: { facilities: "full" } }
  stubFacilitiesRpc({ actorId: ana.id })
  const roomA = area("Room A", { floor: 1, map_room: "a" })
  area("Room B", { floor: 2, map_room: "b" })
  area("Room Loose", { floor: 1 })
  insertRow("facility_area_days", { area_id: roomA.id, work_date: today, status: "clean", done_by: ana.id, done_at: `${today}T01:00:00Z` })
  insertRow("facility_maps", { floor: 2, layout: layout([room("b", "Room B")]) })
  insertRow("facility_maps", { floor: 1, layout: layout([room("a", "Room A"), room("v", "Room Vacant")]) })
})

const open = async () => {
  const user = setupUser()
  renderWithProviders(
    <MemoryRouter initialEntries={["/facilities"]}>
      <FacilitiesPage />
    </MemoryRouter>,
  )
  await screen.findByRole("list", { name: "Areas by status" })
  return user
}
const map = () => within(screen.getByRole("region", { name: "Office map" }))
const findMap = async () => within(await screen.findByRole("region", { name: "Office map" }))
const onMap = (name) => map().queryByRole("button", { name: new RegExp(`^${name}, `) })

describe("the office map", () => {
  it("has a tab per floor with a map, and Both floors", async () => {
    const user = await open()
    const region = await findMap()
    expect(region.getAllByRole("tab").map((t) => t.textContent)).toEqual(["1st floor", "2nd floor", "Both floors"])

    await region.findByRole("button", { name: "Room A, Clean" })
    expect(region.getByText("Room Vacant")).toBeInTheDocument()
    expect(onMap("Room Vacant")).not.toBeInTheDocument()
    expect(onMap("Room B")).not.toBeInTheDocument()

    await user.click(region.getByRole("tab", { name: "2nd floor" }))
    expect(onMap("Room B")).toHaveAccessibleName("Room B, Not yet")
    expect(onMap("Room A")).not.toBeInTheDocument()

    await user.click(region.getByRole("tab", { name: "Both floors" }))
    expect(onMap("Room A")).toBeInTheDocument()
    expect(onMap("Room B")).toBeInTheDocument()
    expect(mocks.models.at(-1).setView).toHaveBeenLastCalledWith("all", false)
  })

  it("has no tabs of floors it does not need", async () => {
    db.internal.rowsOf("facility_maps").splice(0, 1)
    await open()
    expect((await findMap()).getAllByRole("tab").map((t) => t.textContent)).toEqual(["1st floor"])
  })

  it("keeps an area with no room in the list only", async () => {
    await open()
    await findMap()
    expect(screen.getByRole("button", { name: /^Room Loose/ })).toBeInTheDocument()
    expect(onMap("Room Loose")).not.toBeInTheDocument()
  })

  it("follows the list: a tick shows on the map", async () => {
    const user = await open()
    const region = await findMap()
    await region.findByRole("button", { name: "Room A, Clean" })
    await user.click(screen.getByRole("button", { name: "Undo clean for Room A" }))
    expect(await region.findByRole("button", { name: "Room A, Not yet" })).toBeInTheDocument()
  })

  it("opens the same details as the list, from a label or from the model", async () => {
    const user = await open()
    await user.click(await (await findMap()).findByRole("button", { name: "Room A, Clean" }))
    const panel = within(await screen.findByRole("complementary", { name: "Area details" }))
    expect(panel.getByRole("heading", { name: "Room A" })).toBeInTheDocument()

    await user.click(panel.getByRole("button", { name: "All areas" }))
    const bId = db.rows("facility_areas").find((a) => a.name === "Room B").id
    mocks.models.at(-1).options.onPick(bId)
    expect(await screen.findByRole("heading", { name: "Room B" })).toBeInTheDocument()
    // The map turns to the chosen area's floor.
    await waitFor(() => expect(onMap("Room B")).toBeInTheDocument())
  })

  it("zooms and resets from buttons, and is put away with the page", async () => {
    const user = await open()
    const region = await findMap()
    await user.click(await region.findByRole("button", { name: "Zoom in" }))
    await user.click(region.getByRole("button", { name: "Zoom out" }))
    await user.click(region.getByRole("button", { name: "Reset the view" }))
    const model = mocks.models.at(-1)
    expect(model.zoom.mock.calls).toEqual([[1.25], [0.8]])
    expect(model.home).toHaveBeenCalled()
  })

  it("is behind a Map switch on a phone, which opens on the list", async () => {
    setScreen(375)
    const user = await open()
    expect(await screen.findByRole("tab", { name: "Map" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true")
    expect(screen.queryByRole("region", { name: "Office map" })).not.toBeInTheDocument()
    expect(mocks.models).toHaveLength(0)

    await user.click(screen.getByRole("tab", { name: "Map" }))
    await findMap()
    expect(screen.queryByRole("button", { name: /^Room Loose/ })).not.toBeInTheDocument()
  })

  it("says the 3D map is still loading, with the list ready to use beside it", async () => {
    let arrive
    const listMaps = facilitiesService.listMaps
    vi.spyOn(facilitiesService, "listMaps").mockImplementationOnce(async () => {
      await new Promise((resolve) => { arrive = resolve })
      return listMaps()
    })
    const user = await open()
    expect((await findMap()).getByRole("status")).toHaveTextContent("The 3D map is still loading…You can use the list for now.")
    await user.click(screen.getByRole("button", { name: "Undo clean for Room A" }))
    expect(await screen.findByRole("button", { name: "Mark Room A clean" })).toBeInTheDocument()

    arrive()
    expect(await screen.findByRole("button", { name: "Room A, Not yet" })).toBeInTheDocument()
    expect(screen.queryByText("The 3D map is still loading…")).not.toBeInTheDocument()
  })

  it.each([
    ["the device cannot show 3D", () => { mocks.webgl = false }],
    ["no floor has a map", () => { db.internal.rowsOf("facility_maps").length = 0 }],
  ])("is not there when %s, and the list takes its place", async (_, arrange) => {
    arrange()
    await open()
    expect(await screen.findByText("No area chosen.")).toBeInTheDocument()
    expect(screen.queryByRole("region", { name: "Office map" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /^Room A/ })).toBeInTheDocument()
  })
})
