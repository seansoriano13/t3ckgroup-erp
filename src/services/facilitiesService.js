import { supabase } from "@/lib/supabase";

// Spec #782. The tables are read here; every write is a database function that
// checks the caller and leaves the history line.

const AREA = "id, name, floor, weekdays, sort_order, active, retired_at, map_room, created_at";

/** `employee id -> { id, name }` for the people named in rows. */
export async function people(ids) {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!wanted.length) return new Map();
  const { data, error } = await supabase.from("employees").select("id, name").in("id", wanted);
  if (error) throw error;
  return new Map(data.map((e) => [e.id, e]));
}

export async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

export const facilitiesService = {
  /** Every area, retired ones too, in list order. */
  async listAreas() {
    const { data, error } = await supabase.from("facility_areas").select(AREA).order("sort_order").order("name");
    if (error) throw error;
    return data ?? [];
  },

  /** What was done on one Manila day, each row with its `person`. */
  async listDay(date) {
    const { data, error } = await supabase
      .from("facility_area_days")
      .select("area_id, work_date, status, done_by, done_at, skip_reason")
      .eq("work_date", date);
    if (error) throw error;
    const names = await people((data ?? []).map((r) => r.done_by));
    return (data ?? []).map((r) => ({ ...r, person: names.get(r.done_by) ?? null }));
  },

  /** An area's history, newest first, each line with its `actor`. */
  async listHistory(areaId) {
    const { data, error } = await supabase
      .from("facility_events")
      .select("id, area_id, work_date, kind, actor_id, detail, created_at")
      .eq("area_id", areaId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    const names = await people((data ?? []).map((r) => r.actor_id));
    return (data ?? []).map((r) => ({ ...r, actor: names.get(r.actor_id) ?? null }));
  },

  /** The office map (#1816): `{ floor, layout }` for each floor that has one, lowest first. */
  async listMaps() {
    const { data, error } = await supabase.from("facility_maps").select("floor, layout").order("floor");
    if (error) throw error;
    return data ?? [];
  },
  saveMap: (floor, layout) => call("facility_map_save", { p_floor: floor, p_layout: layout }),

  tick: (areaId, date) => call("facilities_tick", { p_area: areaId, p_date: date }),
  untick: (areaId, date) => call("facilities_untick", { p_area: areaId, p_date: date }),
  skip: (areaId, date, reason = null) => call("facilities_skip", { p_area: areaId, p_date: date, p_reason: reason }),
  unskip: (areaId, date) => call("facilities_unskip", { p_area: areaId, p_date: date }),

  /** No `id` adds an area. `weekdays` null is every day. */
  saveArea: ({ id = null, name, floor = null, weekdays = null, map_room = null }) =>
    call("facility_area_save", { p_id: id, p_name: name, p_floor: floor, p_weekdays: weekdays, p_map_room: map_room }),
  setAreaActive: (id, active) => call("facility_area_set_active", { p_id: id, p_active: active }),
  reorderAreas: (ids) => call("facility_areas_reorder", { p_ids: ids }),
};
