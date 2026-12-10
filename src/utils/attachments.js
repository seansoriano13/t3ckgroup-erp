/**
 * Helpers for file attachments.
 *
 * Files live on Cloudinary (see storageService.uploadFileToCloudinary) and the
 * descriptors are stored as JSON on the owning row — `metadata.attachments` for
 * log notes, an `attachments` column for leave/overtime applications. Task
 * comments stored a bare URL string instead of a descriptor, so everything
 * reads through `toDescriptor`.
 */

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB: photos and documents
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB: about 1 to 1.5 minutes of phone video
export const VIDEO_SHRINK_MAX_BYTES = 40 * 1024 * 1024; // 40 MB: the largest video Cloudinary will shrink to 720p while it uploads (Free plan)
export const MAX_PHOTO_SIDE = 2000; // px, longest side, applied in the browser before upload

/** True for a video file or descriptor, by MIME type first, extension as a fallback. */
export function isVideoFile(file) {
  if (!file) return false;
  if (file.type?.startsWith("video/")) return true;
  return /\.(mp4|webm|mov|avi)$/i.test(file.name || "");
}

/** True for a video small enough for Cloudinary to shrink to 720p as it arrives. Bigger videos are stored as uploaded. */
export function shrinksOnUpload(file) {
  return isVideoFile(file) && (file?.size ?? Infinity) <= VIDEO_SHRINK_MAX_BYTES;
}

/** The size limit that applies to this file's kind. */
export function maxBytesFor(file) {
  return isVideoFile(file) ? MAX_VIDEO_BYTES : MAX_ATTACHMENT_BYTES;
}

/** The refusal shown when a file is over its limit, naming the limit for its kind. */
export function sizeLimitMessage(file, limit = maxBytesFor(file)) {
  const mb = Math.round(limit / (1024 * 1024));
  return isVideoFile(file) ? `Videos can be up to ${mb} MB` : `Files can be up to ${mb} MB`;
}

/** True when the file is over the limit for its kind (or an explicit limit). */
export function isOverLimit(file, limit = maxBytesFor(file)) {
  return (file?.size ?? 0) > limit;
}

export const ALLOWED_MIME_TYPES = [
  // Images
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/svg+xml",
  // Documents
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/rtf",
  // Videos (kept short by MAX_ATTACHMENT_BYTES, not by codec)
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-msvideo",
  // Archives
  "application/zip",
  "application/x-zip-compressed",
  "application/x-rar-compressed",
  "application/x-7z-compressed",
];

export const ALLOWED_EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv", ".zip", ".rar", ".7z",
  ".mp4", ".webm", ".mov", ".avi",
];

export const ALLOWED_EXTENSIONS_STRING = [...ALLOWED_EXTENSIONS, ...ALLOWED_MIME_TYPES].join(",");

export function isAllowedAttachment(file) {
  if (!file) return false;
  if (ALLOWED_MIME_TYPES.includes(file.type)) return true;
  const name = file.name || "";
  const lowerName = name.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext)) || file.type.startsWith("image/");
}

function fileNameFromUrl(url) {
  try {
    return (
      decodeURIComponent(new URL(url).pathname.split("/").pop()) || "Attachment"
    );
  } catch {
    return "Attachment";
  }
}

export function toDescriptor(attachment) {
  if (!attachment) return null;
  if (typeof attachment === "string") {
    return { url: attachment, name: fileNameFromUrl(attachment), type: "" };
  }
  // A private file (#1620) has a bucket path and no link; its link is signed when it is opened.
  if (!attachment.url && !attachment.path) return null;
  return {
    url: attachment.url,
    name: attachment.name || (attachment.url ? fileNameFromUrl(attachment.url) : "Attachment"),
    type: attachment.type || "",
    bytes: attachment.bytes,
    ...(attachment.path ? { path: attachment.path, bucket: attachment.bucket } : {}),
  };
}

export function isImageAttachment(descriptor) {
  if (descriptor?.type?.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|avif|bmp|svg)(\?|$)/i.test(descriptor?.url || "");
}

/**
 * Attachment-condition "Accepts" groups (issue #203) — the multi-select an
 * Operations Manager picks from ("PDF or Images") instead of typing a
 * document type. Each group maps to the extensions and MIME types that
 * satisfy it; `attachmentAcceptType` below is how an uploaded file's group
 * gets tagged onto `sor_condition_status`/the log metadata for
 * `evaluateCondition`'s `accepts` match.
 */
export const ATTACHMENT_ACCEPT_GROUPS = {
  pdf: {
    label: "PDF",
    extensions: [".pdf"],
    mimeTypes: ["application/pdf"],
  },
  image: {
    label: "Images",
    extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg"],
    mimeTypes: [
      "image/jpeg",
      "image/png",
      "image/gif",
      "image/webp",
      "image/avif",
      "image/bmp",
      "image/svg+xml",
    ],
  },
  word: {
    label: "Word",
    extensions: [".doc", ".docx"],
    mimeTypes: [
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  },
  excel: {
    label: "Excel",
    extensions: [".xls", ".xlsx"],
    mimeTypes: [
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
  },
  powerpoint: {
    label: "PowerPoint",
    extensions: [".ppt", ".pptx"],
    mimeTypes: [
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  },
  video: {
    label: "Video",
    extensions: [".mp4", ".webm", ".mov", ".avi"],
    mimeTypes: ["video/mp4", "video/webm", "video/quicktime", "video/x-msvideo"],
  },
  archive: {
    label: "Archive",
    extensions: [".zip", ".rar", ".7z"],
    mimeTypes: [
      "application/zip",
      "application/x-zip-compressed",
      "application/x-rar-compressed",
      "application/x-7z-compressed",
    ],
  },
};

/** Labels for a condition's `accepts` list, joined for display ("PDF, Images"), or "Any" when empty. */
export function acceptsLabel(accepts = []) {
  if (!Array.isArray(accepts) || accepts.length === 0) return "Any";
  return accepts.map((key) => ATTACHMENT_ACCEPT_GROUPS[key]?.label || key).join(", ");
}

/**
 * Which Accepts group a file belongs to, by MIME type first and extension as
 * a fallback (Cloudinary sometimes drops the MIME type) — null when the file
 * matches no known group. This is the value stored as an attachment's `type`
 * for `evaluateCondition`'s `accepts` match (constants/stageGate.js).
 */
export function attachmentAcceptType(file) {
  if (!file) return null;
  const mime = file.type || "";
  const name = (file.name || "").toLowerCase();
  for (const [key, group] of Object.entries(ATTACHMENT_ACCEPT_GROUPS)) {
    if (mime && group.mimeTypes.includes(mime)) return key;
  }
  for (const [key, group] of Object.entries(ATTACHMENT_ACCEPT_GROUPS)) {
    if (group.extensions.some((ext) => name.endsWith(ext))) return key;
  }
  return null;
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Attachments to show in a file list. Picking an existing SOR file onto a
 * Stage Condition adds a `linked: true` entry (the same file, stamped as
 * evidence for that condition). It counts for the condition but is not a
 * second file, so lists skip it.
 */
export function listableAttachments(attachments) {
  return (attachments || []).filter((a) => !a?.linked);
}
