import { stubRpc } from "@/test/msw/server"
import { db, insertRow, updateRow } from "@/test/db/store"

/**
 * The Facilities functions (20270201090000_1854) live in Postgres, which the fake database does not
 * execute. These stand in for them: they write the day's row, the area and the history line. Who may
 * do what, and what is refused, is the policy tier's to prove (1854-facilities).
 */
export function stubFacilitiesRpc({ actorId }) {
  const rows = (table) => db.internal.rowsOf(table)
  const area = (id) => rows("facility_areas").find((a) => a.id === id)
  const event = (kind, fields = {}) =>
    insertRow("facility_events", { kind, actor_id: actorId, detail: {}, created_at: new Date().toISOString(), ...fields })
  const dropDay = (p_area, p_date) => {
    const days = rows("facility_area_days")
    const at = days.findIndex((d) => d.area_id === p_area && d.work_date === p_date)
    if (at >= 0) days.splice(at, 1)
    return at >= 0
  }

  stubRpc("facilities_tick", ({ p_area, p_date }) => {
    dropDay(p_area, p_date)
    insertRow("facility_area_days", { area_id: p_area, work_date: p_date, status: "clean", done_by: actorId, done_at: new Date().toISOString() })
    event("ticked", { area_id: p_area, work_date: p_date, detail: { from: "not_yet", to: "clean" } })
    return null
  })
  stubRpc("facilities_untick", ({ p_area, p_date }) => {
    if (dropDay(p_area, p_date)) event("unticked", { area_id: p_area, work_date: p_date })
    return null
  })
  stubRpc("facilities_skip", ({ p_area, p_date, p_reason }) => {
    insertRow("facility_area_days", { area_id: p_area, work_date: p_date, status: "skipped", done_by: actorId, done_at: new Date().toISOString(), skip_reason: p_reason })
    event("skipped", { area_id: p_area, work_date: p_date, detail: { from: "not_yet", to: "skipped", reason: p_reason } })
    return null
  })
  stubRpc("facilities_unskip", ({ p_area, p_date }) => {
    if (dropDay(p_area, p_date)) event("unskipped", { area_id: p_area, work_date: p_date })
    return null
  })
  const job = (id) => rows("facility_jobs").find((j) => j.id === id)
  stubRpc("facility_job_add", ({ p_date, p_name }) =>
    insertRow("facility_jobs", { work_date: p_date, employee_id: actorId, name: p_name, created_at: new Date().toISOString(), removed_at: null }).id)
  stubRpc("facility_job_rename", ({ p_job, p_name }) => {
    updateRow("facility_jobs", job(p_job), { name: p_name })
    return null
  })
  stubRpc("facility_job_remove", ({ p_job }) => {
    updateRow("facility_jobs", job(p_job), { removed_at: new Date().toISOString() })
    return null
  })
  stubRpc("facility_area_save", ({ p_id, p_name, p_floor, p_weekdays, p_map_room }) => {
    const fields = { name: p_name, floor: p_floor, weekdays: p_weekdays, map_room: p_map_room }
    if (p_id) {
      updateRow("facility_areas", area(p_id), fields)
      return p_id
    }
    const sort_order = Math.max(0, ...rows("facility_areas").map((a) => a.sort_order)) + 1
    return insertRow("facility_areas", { ...fields, sort_order }).id
  })
  stubRpc("facility_area_set_active", ({ p_id, p_active }) => {
    updateRow("facility_areas", area(p_id), { active: p_active, retired_at: p_active ? null : new Date().toISOString() })
    return null
  })
  stubRpc("facility_areas_reorder", ({ p_ids }) => {
    p_ids.forEach((id, i) => updateRow("facility_areas", area(id), { sort_order: i + 1 }))
    return null
  })
  stubRpc("facility_map_save", ({ p_floor, p_layout }) => {
    const row = rows("facility_maps").find((m) => m.floor === p_floor)
    if (row) row.layout = p_layout
    else insertRow("facility_maps", { floor: p_floor, layout: p_layout, updated_by: actorId })
    event("map_saved", { detail: { floor: p_floor } })
    return null
  })
}
