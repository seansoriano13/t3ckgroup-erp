/**
 * Pure helpers for scripts/copy-hr-attachments-to-private.mjs (#1620): what a Cloudinary link points at,
 * which descriptors still need copying, and what the row's descriptor becomes afterwards.
 */
import { randomUUID } from "node:crypto";

export const HR_ATTACHMENTS_BUCKET = "hr-attachments";

/** Every table with an applicant's attachments column. */
export const HR_ATTACHMENT_TABLES = ["offset_leaves", "sil_leaves", "lwop_leaves", "overtime_requests", "undertime_requests"];

const safeFileName = (name) => (name || "file").replace(/[^A-Za-z0-9._-]/g, "_");

/**
 * Reads a Cloudinary delivery link: `https://res.cloudinary.com/<cloud>/<image|video|raw>/upload/[v123/]<public id>`.
 * Returns { cloudName, resourceType, publicId } or null for anything else. Images and videos are deleted by
 * their public id without the extension; raw files keep it.
 */
export function parseCloudinaryUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "res.cloudinary.com") return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  // [cloud, resource type, delivery type, ...]
  const [cloudName, resourceType, deliveryType, ...rest] = parts;
  if (!cloudName || !["image", "video", "raw"].includes(resourceType) || deliveryType !== "upload") return null;
  if (/^v\d+$/.test(rest[0] || "")) rest.shift();
  if (!rest.length) return null;
  let publicId = decodeURIComponent(rest.join("/"));
  if (resourceType !== "raw") publicId = publicId.replace(/\.[A-Za-z0-9]+$/, "");
  return { cloudName, resourceType, publicId };
}

/** A descriptor still sitting on Cloudinary: a link and no private path. */
export const needsCopy = (d) => Boolean(d && typeof d === "object" && d.url && !d.path);

/** A copied descriptor whose Cloudinary original has not been deleted yet. */
export const needsOriginalDeleted = (d) => Boolean(d && typeof d === "object" && d.path && d.migratedFrom);

/** The private-bucket path a copy of this descriptor goes to: `<employee id>/<uuid>-<name>`. */
export function privatePathFor(employeeId, descriptor, uuid = randomUUID()) {
  return `${employeeId}/${uuid}-${safeFileName(descriptor.name || "file")}`;
}

/**
 * What the row stores once the file is copied. `migratedFrom` keeps the original link until the delete step
 * has removed it from Cloudinary, so the two steps can run apart.
 */
export function copiedDescriptor(descriptor, path, bytes) {
  return {
    path,
    bucket: HR_ATTACHMENTS_BUCKET,
    name: descriptor.name || "Attachment",
    type: descriptor.type || "",
    bytes: bytes ?? descriptor.bytes ?? null,
    migratedFrom: descriptor.url,
  };
}

/** The descriptor after its Cloudinary original is gone: the link is dropped, the date is kept. */
export function originalDeletedDescriptor(descriptor, at = new Date().toISOString()) {
  const { migratedFrom: _gone, ...rest } = descriptor;
  return { ...rest, originalDeletedAt: at };
}
