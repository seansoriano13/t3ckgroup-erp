import { Camera, ImagePlus } from "lucide-react";
import toast from "react-hot-toast";
import { AttachmentPreviews, UploadProgress } from "@/components/ui/Attachments";
import { FileInput } from "@/components/ui/FileInput";
import { MAX_PHOTOS } from "./usePhotos";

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
