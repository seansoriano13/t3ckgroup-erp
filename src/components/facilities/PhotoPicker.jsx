import { Camera, ImagePlus } from "lucide-react";
import toast from "react-hot-toast";
import { AttachmentPreviews, UploadProgress } from "@/components/ui/Attachments";
import { FileInput } from "@/components/ui/FileInput";
import { useFileAttachments } from "@/hooks/useFileAttachments";
import { facilityReportsService } from "@/services/facilityReportsService";

const MAX_PHOTOS = 5;
// Before the phone's photo is shrunk; the bucket holds 10 MB.
const MAX_PICKED_BYTES = 30 * 1024 * 1024;

export function usePhotos(employeeId) {
  return useFileAttachments({
    max: MAX_PHOTOS,
    maxBytes: MAX_PICKED_BYTES,
    uploadFile: facilityReportsService.uploader(employeeId),
  });
}

/** Up to five photos, from the camera or the gallery. `photos` is usePhotos(). */
export default function PhotoPicker({ label, photos, disabled }) {
  const add = (files) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length < files.length) toast.error("Only photos can be added.");
    photos.addFiles(images);
  };
  const full = photos.files.length >= MAX_PHOTOS;
  const button = { accept: "image/*", onFiles: add, disabled: disabled || full, className: "h-12 flex-1" };

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <AttachmentPreviews files={photos.files} onRemove={photos.removeFile} disabled={disabled} />
      <div className="flex gap-2">
        <FileInput {...button} capture="environment">
          <Camera /> Take photo
        </FileInput>
        <FileInput {...button} multiple>
          <ImagePlus /> Choose
        </FileInput>
      </div>
      <UploadProgress attachments={photos} />
    </div>
  );
}
