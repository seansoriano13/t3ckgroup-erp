import { supabase } from "@/lib/supabase";
import { call, people } from "./facilitiesService";
import { privateFileService } from "./privateFileService";

// Spec #782, #1856: reports that an area needs cleaning.

export const FACILITY_PHOTOS_BUCKET = "facility-photos";

/** The stored `[{ path, name }]` as descriptors AttachmentList can open. */
export const photoFiles = (photos) =>
  (photos ?? []).map((p) => ({ ...p, bucket: FACILITY_PHOTOS_BUCKET, type: "image/jpeg" }));

export const facilityReportsService = {
  /** Every open report, each with the people still on it, first reporter first. */
  async listOpen() {
    const reports = await supabase.from("facility_reports").select("id, area_id, created_at").eq("status", "open");
    if (reports.error) throw reports.error;
    const ids = (reports.data ?? []).map((r) => r.id);
    if (!ids.length) return [];
    const on = await supabase
      .from("facility_report_people")
      .select("report_id, employee_id, note, photos, created_at, taken_back_at")
      .in("report_id", ids)
      .order("created_at");
    if (on.error) throw on.error;
    const names = await people((on.data ?? []).map((p) => p.employee_id));
    return reports.data.map((r) => ({
      ...r,
      people: (on.data ?? [])
        .filter((p) => p.report_id === r.id && !p.taken_back_at)
        .map((p) => ({ ...p, person: names.get(p.employee_id) ?? null })),
    }));
  },

  /** An `uploadFile` for useFileAttachments: into the sender's own folder. */
  uploader: (employeeId) => (file, opts) => privateFileService.upload(FACILITY_PHOTOS_BUCKET, employeeId, file, opts),

  report: (areaId, note, photos) => call("facilities_report", { p_area: areaId, p_note: note, p_photos: photos }),
  close: (reportId, date, photos = []) =>
    call("facilities_close_report", { p_report: reportId, p_date: date, p_after_photos: photos }),
  takeBack: (reportId) => call("facilities_take_back_report", { p_report: reportId }),
};
