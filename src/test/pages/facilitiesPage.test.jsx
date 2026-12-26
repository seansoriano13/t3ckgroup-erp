/** #1854 (spec #782): the Facilities page. Rooms are invented. */
import { useEffect } from "react"
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router"
import toast from "react-hot-toast"
import { beforeEach, describe, expect, it, vi } from "vitest"
import FacilitiesPage from "@/pages/facilities/index"
import { renderWithProviders, setupUser } from "@/test/support"
import { db, insertRow } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import { stubFacilitiesRpc } from "@/test/stubs/facilitiesRpc"
import { makeEmployee } from "@/test/factories"
import { formatManilaTime, manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate"

const mocks = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }))
vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

const today = manilaToday()
const daysAgo = (n) => manilaDate(new Date(parseManilaDate(today).getTime() - n * 86_400_000))
const weekday = parseManilaDate(today).getDay() || 7

let ana
const area = (name, extra = {}) =>
  insertRow("facility_areas", { name, sort_order: db.rows("facility_areas").length + 1, created_at: "2020-01-01T00:00:00Z", ...extra })
const handled = (a, date, extra = {}) =>
  insertRow("facility_area_days", { area_id: a.id, work_date: date, status: "clean", done_by: ana.id, done_at: `${date}T01:15:00Z`, ...extra })
const dayOf = (a) => db.rows("facility_area_days").filter((d) => d.area_id === a.id && d.work_date === today)

const setWide = (wide) => {
  window.matchMedia = (query) => ({ matches: wide && query.includes("min-width: 1024px"), media: query, addEventListener: () => {}, removeEventListener: () => {} })
}

const address = { search: "" }
function Address() {
  const { search } = useLocation()
  useEffect(() => {
    address.search = search
  }, [search])
  return null
}

const open = async (path = "/facilities") => {
  const user = setupUser()
  renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <FacilitiesPage />
      <Address />
    </MemoryRouter>,
  )
  await screen.findByRole("list", { name: "Areas by status" })
  return user
}
const counts = () => within(screen.getByRole("list", { name: "Areas by status" })).getAllByRole("listitem").map((li) => li.textContent)
const rowOf = (name) => screen.getByRole("button", { name: new RegExp(`^${name}`) }).closest("li")

/** Facilities staff: `my_access()` answered with the right. */
const asStaff = () => {
  mocks.user = { ...mocks.user, accessRights: { facilities: "full" } }
}

let roomA
beforeEach(() => {
  setWide(false)
  ana = makeEmployee({ name: "Ana Cruz" })
  mocks.user = { ...ana, accessRights: {} }
  stubFacilitiesRpc({ actorId: ana.id })
  area("Room B")
  roomA = area("Room A", { floor: 2 })
  area("Room C", { floor: 1 })
})

describe("Facilities page", () => {
  it("lists today's areas by floor, with each status in words", async () => {
    handled(roomA, today)
    await open()

    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["1st floor", "2nd floor", "No floor yet"])
    expect(within(rowOf("Room A")).getByText("Clean")).toBeInTheDocument()
    expect(within(rowOf("Room A")).getByText(`Ana Cruz · ${formatManilaTime(`${today}T01:15:00Z`)}`)).toBeInTheDocument()
    expect(within(rowOf("Room B")).getByText("Not yet")).toBeInTheDocument()
    expect(counts()).toEqual(["1 Clean", "2 Not yet"])
  })

  it("starts each day empty", async () => {
    handled(roomA, daysAgo(1))
    await open()
    expect(counts()).toEqual(["3 Not yet"])
  })

  it("keeps areas not due today in a closed group, and retired ones off the list", async () => {
    area("Room Studio", { weekdays: [(weekday % 7) + 1] })
    area("Room Gone", { active: false, retired_at: `${daysAgo(3)}T01:00:00Z` })
    const user = await open()

    expect(screen.queryByText("Room Studio")).not.toBeInTheDocument()
    expect(screen.queryByText("Room Gone")).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Not due today (1)" }))
    expect(within(rowOf("Room Studio")).getByText("Not due today")).toBeInTheDocument()
  })

  it("shows someone without the right no tick button", async () => {
    await open()
    expect(screen.queryByRole("button", { name: /^Mark .* clean$/ })).not.toBeInTheDocument()
  })

  it("lets Facilities staff tick an area and undo it", async () => {
    asStaff()
    const user = await open()

    await user.click(screen.getByRole("button", { name: "Mark Room A clean" }))
    expect(within(rowOf("Room A")).getByText("Clean")).toBeInTheDocument()
    await waitFor(() => expect(dayOf(roomA)).toHaveLength(1))

    await user.click(await screen.findByRole("button", { name: "Undo clean for Room A" }))
    await waitFor(() => expect(dayOf(roomA)).toHaveLength(0))
    expect(within(rowOf("Room A")).getByText("Not yet")).toBeInTheDocument()
    expect(db.rows("facility_events").map((e) => e.kind)).toEqual(["ticked", "unticked"])
  })

  it("shows a tick at once, and takes it back with the reason when it is refused", async () => {
    asStaff()
    let refuse
    stubRpc("facilities_tick", () => new Promise((_, reject) => { refuse = reject }))
    const user = await open()

    await user.click(screen.getByRole("button", { name: "Mark Room A clean" }))
    expect(within(rowOf("Room A")).getByText("Clean")).toBeInTheDocument()

    await waitFor(() => expect(refuse).toBeDefined())
    refuse(Object.assign(new Error("The day has changed. Refresh the page."), { code: "22023" }))
    await waitFor(() => expect(within(rowOf("Room A")).getByText("Not yet")).toBeInTheDocument())
    expect(toast.error).toHaveBeenCalledWith("The day has changed. Refresh the page.")
  })

  it("opens an area's details in a window on a narrow screen, with its history newest first", async () => {
    insertRow("facility_events", { area_id: roomA.id, kind: "ticked", actor_id: ana.id, detail: { from: "not_yet" }, created_at: `${daysAgo(2)}T01:00:00Z` })
    insertRow("facility_events", { area_id: roomA.id, kind: "unticked", actor_id: ana.id, created_at: `${daysAgo(1)}T01:00:00Z` })
    handled(roomA, today)
    const user = await open()

    await user.click(screen.getByRole("button", { name: /^Room A/ }))
    const window_ = await screen.findByRole("dialog")
    expect(within(window_).getByText(/^Cleaned by Ana Cruz at /)).toBeInTheDocument()
    const lines = within(await within(window_).findByRole("list", { name: "History" })).getAllByRole("listitem")
    expect(lines.map((l) => l.firstChild.textContent)).toEqual(["Ana Cruz undid the clean mark", "Ana Cruz marked it clean"])
    expect(address.search).toBe(`?area=${roomA.id}`)

    await user.click(within(window_).getByRole("button", { name: "Close" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await user.click(screen.getByRole("button", { name: /^Room B/ }))
    expect(within(await screen.findByRole("dialog")).getAllByRole("heading", { name: "Room B" })).not.toHaveLength(0)
  })

  it("swaps the details into a panel on a wide screen, where staff can mark it clean", async () => {
    setWide(true)
    asStaff()
    const user = await open(`/facilities?area=${roomA.id}`)

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    const panel = within(await screen.findByRole("complementary", { name: "Area details" }))
    expect(panel.getByRole("heading", { name: "Room A" })).toBeInTheDocument()
    await user.click(panel.getByRole("button", { name: "Mark clean" }))
    await waitFor(() => expect(dayOf(roomA)).toHaveLength(1))
    expect(await panel.findByRole("button", { name: "Undo clean" })).toBeInTheDocument()

    await user.click(panel.getByRole("button", { name: "All areas" }))
    expect(screen.queryByRole("heading", { name: "Room A" })).not.toBeInTheDocument()
    expect(address.search).toBe("")
  })

  it("opens a past day from its address, read only, and says Not cleaned", async () => {
    asStaff()
    handled(roomA, daysAgo(1))
    await open(`/facilities?date=${daysAgo(1)}`)

    expect(within(rowOf("Room A")).getByText("Clean")).toBeInTheDocument()
    expect(within(rowOf("Room B")).getByText("Not cleaned")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^(Mark|Undo)/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText("Go to date")).toHaveValue(daysAgo(1))
  })

  it("moves between days, keeping each day in the address", async () => {
    const user = await open()
    expect(screen.getByRole("button", { name: "Next day" })).toBeDisabled()

    await user.click(screen.getByRole("button", { name: "Previous day" }))
    expect(address.search).toBe(`?date=${daysAgo(1)}`)
    await user.click(screen.getByRole("button", { name: "Today" }))
    expect(address.search).toBe("")
  })

  it.each(["2099-01-01", "2026-02-31", "yesterday"])("shows today for the address %s", async (date) => {
    await open(`/facilities?date=${date}`)
    expect(screen.getByLabelText("Go to date")).toHaveValue(today)
  })
})
