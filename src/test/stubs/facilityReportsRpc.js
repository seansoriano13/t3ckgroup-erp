import { stubRpc } from "@/test/msw/server"
import { db, insertRow, updateRow } from "@/test/db/store"

/**
 * The report functions (20270201110000_1856) live in Postgres, which the fake database does not
 * execute. These stand in for them: they write the report, its people and the history line. Who may
 * do what, the notices and the tick that closes a report are the policy tier's to prove.
 */
export function stubFacilityReportsRpc({ actorId }) {
  const rows = (table) => db.internal.rowsOf(table)
  const openOn = (areaId) => rows("facility_reports").find((r) => r.area_id === areaId && r.status === "open")
  const onIt = (reportId) => rows("facility_report_people").filter((p) => p.report_id === reportId)
  const event = (area_id, kind, detail) =>
    insertRow("facility_events", { area_id, kind, actor_id: actorId, detail, created_at: new Date().toISOString() })

  stubRpc("facilities_report", ({ p_area, p_note, p_photos }) => {
    const open = openOn(p_area)
    const report = open ?? insertRow("facility_reports", { area_id: p_area, status: "open", created_at: new Date().toISOString() })
    insertRow("facility_report_people", {
      report_id: report.id, employee_id: actorId, note: p_note, photos: p_photos ?? [],
      created_at: new Date().toISOString(), taken_back_at: null,
    })
    event(p_area, open ? "report_joined" : "reported", { report_id: report.id, note: p_note, photos: p_photos ?? [] })
    return report.id
  })
  stubRpc("facilities_close_report", ({ p_report, p_date, p_after_photos }) => {
    const report = rows("facility_reports").find((r) => r.id === p_report)
    updateRow("facility_reports", report, { status: "closed", closed_how: "button", after_photos: p_after_photos ?? [] })
    if (!rows("facility_area_days").some((d) => d.area_id === report.area_id && d.work_date === p_date)) {
      insertRow("facility_area_days", { area_id: report.area_id, work_date: p_date, status: "clean", done_by: actorId, done_at: new Date().toISOString() })
    }
    event(report.area_id, "report_closed", { report_id: p_report, how: "button", photos: p_after_photos ?? [] })
    return null
  })
  stubRpc("facilities_take_back_report", ({ p_report }) => {
    const report = rows("facility_reports").find((r) => r.id === p_report)
    for (const person of onIt(p_report).filter((p) => p.employee_id === actorId)) {
      updateRow("facility_report_people", person, { taken_back_at: new Date().toISOString() })
    }
    if (onIt(p_report).every((p) => p.taken_back_at)) updateRow("facility_reports", report, { status: "taken_back" })
    event(report.area_id, "report_taken_back", { report_id: p_report })
    return null
  })
}
