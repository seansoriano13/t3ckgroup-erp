/** #1856 (spec #782): reporting an area that needs cleaning, on the Facilities page. Rooms are invented. */
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import FacilitiesPage from "@/pages/facilities/index"
import { renderWithProviders, setupUser } from "@/test/support"
import { db, insertRow } from "@/test/db/store"
import { storageObjects } from "@/test/msw/storage"
import { stubFacilitiesRpc } from "@/test/stubs/facilitiesRpc"
import { stubFacilityReportsRpc } from "@/test/stubs/facilityReportsRpc"
import { makeEmployee } from "@/test/factories"
import { manilaToday } from "@/lib/manilaDate"

const mocks = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }))
vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

const today = manilaToday()
let ana
let ben
let roomA

const area = (name) => insertRow("facility_areas", { name, sort_order: db.rows("facility_areas").length + 1, created_at: "2020-01-01T00:00:00Z" })
const reportedBy = (person, note = null) => {
  const report = insertRow("facility_reports", { area_id: roomA.id, status: "open", created_at: `${today}T01:00:00Z` })
  insertRow("facility_report_people", {
    report_id: report.id, employee_id: person.id, note, photos: [], created_at: `${today}T01:00:00Z`, taken_back_at: null,
  })
  return report
}
const asStaff = () => {
  mocks.user = { ...mocks.user, accessRights: { facilities: "full" } }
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
const openArea = () => open(`/facilities?area=${roomA.id}`)
const aPhoto = () => new File(["x"], "spill.jpg", { type: "image/jpeg" })

beforeEach(() => {
  window.matchMedia = (query) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })
  URL.createObjectURL = () => "blob:preview"
  URL.revokeObjectURL = () => {}
  ana = makeEmployee({ name: "Ana Cruz" })
  ben = makeEmployee({ name: "Ben Santos" })
  mocks.user = { ...ana, accessRights: {} }
  stubFacilitiesRpc({ actorId: ana.id })
  stubFacilityReportsRpc({ actorId: ana.id })
  roomA = area("Room A")
  area("Room B")
})

describe("Facilities reports", () => {
  it("lets anyone report an area with one press, with no note or photo", async () => {
    const user = await openArea()
    const panel = await details()

    await user.click(panel.getByRole("button", { name: "Needs cleaning" }))
    await user.click(panel.getByRole("button", { name: "Send report" }))

    await waitFor(() => expect(db.rows("facility_reports")).toHaveLength(1))
    expect(await panel.findByRole("button", { name: "Take back my report" })).toBeInTheDocument()
    expect(within(panel.getByRole("region", { name: "Open report" })).getByText(/^Ana Cruz ·/)).toBeInTheDocument()
  })

  it("sends a note and a photo from the person's own folder", async () => {
    const user = await openArea()
    const panel = await details()

    await user.click(panel.getByRole("button", { name: "Needs cleaning" }))
    await user.upload(document.querySelector("input[type=file][capture]"), aPhoto())
    await user.type(panel.getByLabelText("Note (optional)"), "Coffee on the floor")
    await user.click(panel.getByRole("button", { name: "Send report" }))

    await waitFor(() => expect(db.rows("facility_report_people")).toHaveLength(1))
    const [sent] = db.rows("facility_report_people")
    expect(sent.note).toBe("Coffee on the floor")
    expect(sent.photos).toHaveLength(1)
    expect(sent.photos[0].path.startsWith(`${ana.id}/`)).toBe(true)
    expect(storageObjects.has(`facility-photos/${sent.photos[0].path}`)).toBe(true)
    const report = await panel.findByRole("region", { name: "Open report" })
    expect(within(report).getByText("Coffee on the floor")).toBeInTheDocument()
    expect(await within(report).findByRole("img", { name: "spill.jpg" })).toBeInTheDocument()
  })

  it("shows the open report on the list, and lets a second person join it", async () => {
    reportedBy(ben, "Bin is full")
    const user = await open()

    const row = within(rowOf("Room A"))
    expect(row.getByText("Needs cleaning")).toBeInTheDocument()
    expect(row.getByText(/^Ben Santos ·/)).toBeInTheDocument()
    expect(row.getByText("Bin is full")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /^Room A/ }))
    const panel = await details()
    expect(panel.queryByRole("button", { name: "Take back my report" })).not.toBeInTheDocument()
    expect(panel.queryByRole("button", { name: "Mark clean" })).not.toBeInTheDocument()
    await user.click(panel.getByRole("button", { name: "Add to the report" }))
    await user.click(panel.getByRole("button", { name: "Send report" }))

    await waitFor(() => expect(db.rows("facility_report_people")).toHaveLength(2))
    expect(db.rows("facility_reports")).toHaveLength(1)
    const report = await panel.findByRole("region", { name: "Open report" })
    expect(await within(report).findByText(/^Ana Cruz ·/)).toBeInTheDocument()
  })

  it("lets Facilities staff mark it clean with an after photo", async () => {
    asStaff()
    reportedBy(ben)
    const user = await openArea()
    const panel = await details()

    await user.upload(document.querySelector("input[type=file][capture]"), aPhoto())
    await user.click(panel.getByRole("button", { name: "Mark clean" }))

    await waitFor(() => expect(db.rows("facility_reports")[0].status).toBe("closed"))
    expect(db.rows("facility_reports")[0].after_photos).toHaveLength(1)
    await waitFor(() => expect(panel.queryByRole("region", { name: "Open report" })).not.toBeInTheDocument())
    expect(await panel.findByRole("button", { name: "Undo clean" })).toBeInTheDocument()
    const history = await panel.findByRole("list", { name: "History" })
    expect(await within(history).findByText("Ana Cruz marked the report clean")).toBeInTheDocument()
    expect(await within(history).findByRole("img", { name: "spill.jpg" })).toBeInTheDocument()
  })

  it("closes the report from the row's tick when the area was already ticked", async () => {
    asStaff()
    insertRow("facility_area_days", { area_id: roomA.id, work_date: today, status: "clean", done_by: ana.id, done_at: `${today}T00:30:00Z` })
    reportedBy(ben)
    const user = await open()

    await user.click(screen.getByRole("button", { name: "Mark Room A clean" }))

    await waitFor(() => expect(db.rows("facility_reports")[0].status).toBe("closed"))
    await waitFor(() => expect(within(rowOf("Room A")).getByText("Clean")).toBeInTheDocument())
    expect(db.rows("facility_area_days")).toHaveLength(1)
  })

  it("lets the reporter take their report back", async () => {
    reportedBy(ana)
    const user = await openArea()
    const panel = await details()

    await user.click(panel.getByRole("button", { name: "Take back my report" }))

    await waitFor(() => expect(db.rows("facility_reports")[0].status).toBe("taken_back"))
    await waitFor(() => expect(panel.queryByRole("region", { name: "Open report" })).not.toBeInTheDocument())
    expect(await panel.findByText("Ana Cruz took back their report")).toBeInTheDocument()
  })

  it("leaves a past day as it was: no report, no button", async () => {
    reportedBy(ben)
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
    await open(`/facilities?date=${yesterday}&area=${roomA.id}`)
    const panel = await details()

    expect(panel.getByText("Not cleaned")).toBeInTheDocument()
    expect(panel.queryByRole("button", { name: "Needs cleaning" })).not.toBeInTheDocument()
    expect(panel.queryByRole("region", { name: "Open report" })).not.toBeInTheDocument()
  })
})
