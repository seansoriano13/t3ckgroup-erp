/** #1857 (spec #782): skipping an area and extra jobs, on the Facilities page. Rooms are invented. */
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import toast from "react-hot-toast"
import { beforeEach, describe, expect, it, vi } from "vitest"
import FacilitiesPage from "@/pages/facilities/index"
import { renderWithProviders, setupUser } from "@/test/support"
import { db, insertRow } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import { stubFacilitiesRpc } from "@/test/stubs/facilitiesRpc"
import { makeEmployee, makeTask } from "@/test/factories"
import { manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate"

const mocks = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }))
vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

const today = manilaToday()
const yesterday = manilaDate(new Date(parseManilaDate(today).getTime() - 86_400_000))
let ana
let ben
let roomA

const area = (name, extra = {}) =>
  insertRow("facility_areas", { name, sort_order: db.rows("facility_areas").length + 1, created_at: "2020-01-01T00:00:00Z", ...extra })
const job = (person, name, date = today) =>
  insertRow("facility_jobs", { work_date: date, employee_id: person.id, name, created_at: `${date}T02:00:00Z`, removed_at: null })
const asReader = () => {
  mocks.user = { ...mocks.user, accessRights: {} }
}

const open = async (path = "/facilities") => {
  const user = setupUser()
  renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <FacilitiesPage />
    </MemoryRouter>,
  )
  await screen.findByRole("list", { name: "Areas by status", hidden: true })
  return user
}
const details = async () => within(await screen.findByTestId("area-details"))
const rowOf = (name) => screen.getByRole("button", { name: new RegExp(`^${name}`) }).closest("li")
const jobs = async () => within(await screen.findByRole("region", { name: "Extra jobs" }))

beforeEach(() => {
  // Wide, so the list and the details show together.
  window.matchMedia = (query) => ({ matches: query.includes("min-width: 1024px"), media: query, addEventListener: () => {}, removeEventListener: () => {} })
  ana = makeEmployee({ name: "Ana Cruz" })
  ben = makeEmployee({ name: "Ben Santos" })
  mocks.user = { ...ana, accessRights: { facilities: "full" } }
  stubFacilitiesRpc({ actorId: ana.id })
  roomA = area("Room A")
  area("Room B")
})

describe("skipping an area", () => {
  it("takes a reason, shows it, and can be undone", async () => {
    const user = await open(`/facilities?area=${roomA.id}`)
    const panel = await details()
    await user.click(panel.getByRole("button", { name: "Skip today" }))
    await user.type(panel.getByLabelText("Reason (optional)"), " In use ")
    await user.click(panel.getByRole("button", { name: "Skip" }))

    expect(within(rowOf("Room A")).getByText("Skipped")).toBeInTheDocument()
    expect(within(rowOf("Room A")).getByText("In use")).toBeInTheDocument()
    await waitFor(() => expect(db.rows("facility_area_days")).toHaveLength(1))
    expect(db.rows("facility_area_days")[0]).toMatchObject({ status: "skipped", skip_reason: "In use" })
    expect(panel.getByText(/^Skipped by Ana Cruz at .*: In use$/)).toBeInTheDocument()
    expect(await panel.findByText("Ana Cruz skipped it: In use")).toBeInTheDocument()

    await user.click(panel.getByRole("button", { name: "Undo skip" }))
    await waitFor(() => expect(db.rows("facility_area_days")).toHaveLength(0))
    expect(within(rowOf("Room A")).getByText("Not yet")).toBeInTheDocument()
  })

  it("needs no reason, and the area can still be ticked", async () => {
    const user = await open(`/facilities?area=${roomA.id}`)
    const panel = await details()
    await user.click(panel.getByRole("button", { name: "Skip today" }))
    await user.click(panel.getByRole("button", { name: "Skip" }))
    await waitFor(() => expect(db.rows("facility_area_days")[0]).toMatchObject({ status: "skipped", skip_reason: null }))

    await user.click(screen.getByRole("button", { name: "Mark Room A clean" }))
    await waitFor(() => expect(db.rows("facility_area_days")[0]?.status).toBe("clean"))
    expect(panel.queryByRole("button", { name: /skip/i })).not.toBeInTheDocument()
  })

  it("is for Facilities staff, on an area that is due", async () => {
    const weekday = parseManilaDate(today).getDay() || 7
    const studio = area("Room Studio", { weekdays: [(weekday % 7) + 1] })
    await open(`/facilities?area=${studio.id}`)
    expect((await details()).queryByRole("button", { name: "Skip today" })).not.toBeInTheDocument()
  })

  it("is not offered to someone who only reads", async () => {
    asReader()
    await open(`/facilities?area=${roomA.id}`)
    expect((await details()).queryByRole("button", { name: "Skip today" })).not.toBeInTheDocument()
  })
})

describe("extra jobs", () => {
  it("are added, renamed and removed by the person", async () => {
    const user = await open()
    await user.type((await jobs()).getByLabelText("New extra job"), "Bought soap")
    await user.click((await jobs()).getByRole("button", { name: "Add" }))
    expect(await (await jobs()).findByText("Bought soap")).toBeInTheDocument()
    expect((await jobs()).getByLabelText("New extra job")).toHaveValue("")

    await user.click((await jobs()).getByRole("button", { name: "Rename Bought soap" }))
    const box = (await jobs()).getByLabelText("Name of Bought soap")
    await user.clear(box)
    await user.type(box, "Bought mops")
    await user.click((await jobs()).getByRole("button", { name: "Save" }))
    expect(await (await jobs()).findByText("Bought mops")).toBeInTheDocument()

    await user.click((await jobs()).getByRole("button", { name: "Remove Bought mops" }))
    await waitFor(() => expect(screen.queryByText("Bought mops")).not.toBeInTheDocument())
    expect(db.rows("facility_jobs")[0].removed_at).toBeTruthy()
  })

  it("show to everyone, and only their own person changes them", async () => {
    job(ben, "Watered plants")
    job(ana, "Bought soap")
    await open()
    const section = await jobs()
    expect(section.getByText(/^Ben Santos ·/)).toBeInTheDocument()
    expect(await section.findByRole("button", { name: "Rename Bought soap" })).toBeInTheDocument()
    expect(section.queryByRole("button", { name: "Rename Watered plants" })).not.toBeInTheDocument()
  })

  it("cannot be changed once that day's task is graded", async () => {
    job(ana, "Bought soap")
    makeTask({ logged_by: ana.id, facility_date: today, status: "COMPLETED", grade: 4, evaluated_by: ben.id })
    await open()
    const section = await jobs()
    expect(section.getByText("Bought soap")).toBeInTheDocument()
    expect(section.queryByRole("button", { name: /Rename|Remove|Add/ })).not.toBeInTheDocument()
  })

  it("can be corrected, not added, on a past day", async () => {
    job(ana, "Bought soap", yesterday)
    await open(`/facilities?date=${yesterday}`)
    const section = await jobs()
    expect(await section.findByRole("button", { name: "Rename Bought soap" })).toBeInTheDocument()
    expect(section.queryByLabelText("New extra job")).not.toBeInTheDocument()
  })

  it("take no room when a reader's day has none", async () => {
    asReader()
    await open()
    expect(screen.queryByRole("region", { name: "Extra jobs" })).not.toBeInTheDocument()
  })

  it("say why when the server refuses", async () => {
    stubRpc("facility_job_add", () => { throw Object.assign(new Error("The day has changed. Refresh the page."), { code: "22023" }) })
    const user = await open()
    await user.type((await jobs()).getByLabelText("New extra job"), "Bought soap")
    await user.click((await jobs()).getByRole("button", { name: "Add" }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The day has changed. Refresh the page."))
    expect((await jobs()).getByLabelText("New extra job")).toHaveValue("Bought soap")
  })
})
