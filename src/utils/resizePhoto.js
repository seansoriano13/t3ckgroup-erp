import { MAX_PHOTO_SIDE } from "./attachments";

/** GIFs (animation) and SVGs (vector) are never re-encoded. */
export function isResizablePhoto(file) {
  const type = file?.type || "";
  return type.startsWith("image/") && type !== "image/gif" && type !== "image/svg+xml";
}

async function readSide(file) {
  const bitmap = await createImageBitmap(file);
  const side = Math.max(bitmap.width, bitmap.height);
  bitmap.close?.();
  return side;
}

/**
 * Shrinks a photo in the browser to at most MAX_PHOTO_SIDE px on its longest
 * side. A photo already within that, a GIF and an SVG come back untouched, and
 * so does the original if anything fails (the upload must not be blocked).
 */
export async function resizePhoto(file) {
  if (!isResizablePhoto(file)) return file;
  try {
    if ((await readSide(file)) <= MAX_PHOTO_SIDE) return file;
    // Loaded only when a photo really needs shrinking, not with the app's first download.
    const { default: imageCompression } = await import("browser-image-compression");
    return await imageCompression(file, {
      maxWidthOrHeight: MAX_PHOTO_SIDE,
      maxSizeMB: 10,
      useWebWorker: true,
    });
  } catch (error) {
    console.warn("Photo resize failed, uploading original.", error);
    return file;
  }
}
