import { useFileAttachments } from "@/hooks/useFileAttachments";
import { facilityReportsService } from "@/services/facilityReportsService";

export const MAX_PHOTOS = 5;
// Before the phone's photo is shrunk; the bucket holds 10 MB.
const MAX_PICKED_BYTES = 30 * 1024 * 1024;

/** The photos being added to a report, sent into the person's own folder. */
export function usePhotos(employeeId) {
  return useFileAttachments({
    max: MAX_PHOTOS,
    maxBytes: MAX_PICKED_BYTES,
    uploadFile: facilityReportsService.uploader(employeeId),
  });
}
