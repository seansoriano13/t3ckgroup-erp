import { supabase } from "../lib/supabase";
import { systemAuditLogService } from "./systemAuditLogService";

const FIELDS = "id, holiday_date, name, kind, region";

/**
 * The company holiday list (table company_holidays). Everyone signed in reads it; only HR and
 * Super Admin can change it, which the database checks. Each change leaves a line in the
 * activity log, as the day-shift settings do.
 */
export const holidayService = {
  /** Every holiday, oldest first. The list is small: a few dozen days a year. */
  async getHolidays() {
    const { data, error } = await supabase
      .from("company_holidays")
      .select(FIELDS)
      .order("holiday_date", { ascending: true })
      .order("region", { ascending: true, nullsFirst: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  },

  async addHoliday({ holidayDate, name, kind, region }, actorId) {
    const { data, error } = await supabase
      .from("company_holidays")
      .insert({ holiday_date: holidayDate, name: name.trim(), kind, region: region?.trim() || null })
      .select(FIELDS)
      .single();
    if (error) throw new Error(friendly(error));
    log(actorId, data.id, `Added holiday ${data.name} on ${data.holiday_date}`, { event: "HOLIDAY_ADDED", holiday: data });
    return data;
  },

  async updateHoliday(id, { holidayDate, name, kind, region }, actorId) {
    const { data, error } = await supabase
      .from("company_holidays")
      .update({
        holiday_date: holidayDate,
        name: name.trim(),
        kind,
        region: region?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select(FIELDS)
      .single();
    if (error) throw new Error(friendly(error));
    log(actorId, id, `Changed holiday ${data.name} on ${data.holiday_date}`, { event: "HOLIDAY_CHANGED", holiday: data });
    return data;
  },

  async removeHoliday(holiday, actorId) {
    const { error } = await supabase.from("company_holidays").delete().eq("id", holiday.id);
    if (error) throw new Error(error.message);
    log(actorId, holiday.id, `Removed holiday ${holiday.name} on ${holiday.holiday_date}`, { event: "HOLIDAY_REMOVED", holiday });
  },
};

function friendly(error) {
  if (error.code === "23505") return "There is already a holiday on that day for that place.";
  return error.message;
}

function log(actorId, id, text, metadata) {
  systemAuditLogService.addSystemEvent("HR_SETTINGS", `holiday-${id}`, text, metadata, actorId).catch(console.error);
}
