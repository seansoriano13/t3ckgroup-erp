import { supabase } from "@/lib/supabase";
import { TASK_STATUS } from "@/constants/status";
import { call, people } from "./facilitiesService";

// Spec #782, #1857: extra jobs, the work of a day that is not an area.

export const facilityJobsService = {
  /** The jobs of one Manila day, in the order they were logged, each with its `person`. */
  async listDay(date) {
    const { data, error } = await supabase
      .from("facility_jobs")
      .select("id, employee_id, name, created_at")
      .eq("work_date", date)
      .is("removed_at", null)
      .order("created_at");
    if (error) throw error;
    const names = await people((data ?? []).map((j) => j.employee_id));
    return (data ?? []).map((j) => ({ ...j, person: names.get(j.employee_id) ?? null }));
  },

  /** Whether the person's cleaning task of that day still takes changes: it is not graded yet. */
  async dayIsOpen(date, employeeId) {
    const { data, error } = await supabase
      .from("tasks")
      .select("status, evaluated_by, converted_to_group_task_id")
      .eq("logged_by", employeeId)
      .eq("facility_date", date)
      .maybeSingle();
    if (error) throw error;
    const graded = [TASK_STATUS.COMPLETE, TASK_STATUS.NOT_APPROVED].includes(data?.status) || !!data?.evaluated_by;
    return !graded && !data?.converted_to_group_task_id;
  },

  add: (date, name) => call("facility_job_add", { p_date: date, p_name: name }),
  rename: (id, name) => call("facility_job_rename", { p_job: id, p_name: name }),
  remove: (id) => call("facility_job_remove", { p_job: id }),
};
