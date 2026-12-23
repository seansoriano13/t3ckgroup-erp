import { MAX_PHOTO_SIDE } from "./attachments";

/**
 * How a picture is changed: turned (`rotate`, clockwise), then flipped, then cut to `crop`. The crop is in parts
 * of the turned picture (0 to 1), so it means the same at any size.
 */
export const PLAIN_EDIT = { rotate: 0, flipH: false, flipV: false, crop: { x: 0, y: 0, w: 1, h: 1 } };

/** The smallest crop, as a part of each side. */
export const MIN_CROP = 0.05;

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

/** True when the edit changes nothing. */
export const isPlainEdit = ({ rotate, flipH, flipV, crop }) =>
  rotate === 0 && !flipH && !flipV && crop.x < 0.001 && crop.y < 0.001 && crop.w > 0.999 && crop.h > 0.999;

/** The picture's size once turned. */
export const turnedSize = (width, height, rotate) => (rotate % 180 === 0 ? { width, height } : { width: height, height: width });

/** A quarter turn, `direction` 1 to the right or -1 to the left. The crop stays on the same part of the picture. */
export function turnEdit({ rotate, flipH, flipV, crop: { x, y, w, h } }, direction) {
  return {
    rotate: (rotate + direction * 90 + 360) % 360,
    // Flips happen after the turn, so a side-to-side flip becomes a top-to-bottom one.
    flipH: flipV,
    flipV: flipH,
    crop: direction > 0 ? { x: 1 - y - h, y: x, w: h, h: w } : { x: y, y: 1 - x - w, w: h, h: w },
  };
}

/** Flips the picture as it is seen now; the crop stays on the same part of it. */
export function flipEdit(edit, axis) {
  const { x, y, w, h } = edit.crop;
  return axis === "h"
    ? { ...edit, flipH: !edit.flipH, crop: { x: 1 - x - w, y, w, h } }
    : { ...edit, flipV: !edit.flipV, crop: { x, y: 1 - y - h, w, h } };
}

/** Moves the crop, kept inside the picture. */
export const moveCrop = (crop, dx, dy) => ({ ...crop, x: clamp(crop.x + dx, 0, 1 - crop.w), y: clamp(crop.y + dy, 0, 1 - crop.h) });

/** The largest crop of a shape, around the middle of the current one. `ratio` is width / height in parts of the picture. */
export function shapeCrop(crop, ratio) {
  const w = Math.min(1, ratio);
  const h = w / ratio;
  return moveCrop({ x: crop.x + crop.w / 2 - w / 2, y: crop.y + crop.h / 2 - h / 2, w, h }, 0, 0);
}

/**
 * Drags one handle: `handle` names its sides ("n", "se", ...). With a `ratio` (width / height, in parts of the
 * picture) the shape is kept; the opposite side or corner stays where it is.
 */
export function resizeCrop(crop, handle, dx, dy, ratio = null) {
  let left = crop.x;
  let top = crop.y;
  let right = crop.x + crop.w;
  let bottom = crop.y + crop.h;
  if (handle.includes("w")) left = clamp(left + dx, 0, right - MIN_CROP);
  if (handle.includes("e")) right = clamp(right + dx, left + MIN_CROP, 1);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - MIN_CROP);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + MIN_CROP, 1);
  if (!ratio) return { x: left, y: top, w: right - left, h: bottom - top };

  // A side handle sets the size by itself; a corner by whichever way was dragged further.
  const byHeight = handle === "n" || handle === "s" || (handle.length === 2 && (bottom - top) * ratio > right - left);
  const roomW = handle.includes("w") ? right : 1 - left;
  const roomH = handle.includes("n") ? bottom : 1 - top;
  const least = Math.max(MIN_CROP, MIN_CROP * ratio);
  const w = clamp(byHeight ? (bottom - top) * ratio : right - left, least, Math.max(least, Math.min(roomW, roomH * ratio)));
  const h = w / ratio;
  return { x: handle.includes("w") ? right - w : left, y: handle.includes("n") ? bottom - h : top, w, h };
}

/** Draws the changed picture and returns it as a file: PNG stays PNG, the rest become JPG. */
export async function renderPictureEdit(image, edit, { name, type }) {
  const { width, height } = turnedSize(image.naturalWidth, image.naturalHeight, edit.rotate);
  const cutW = Math.max(1, edit.crop.w * width);
  const cutH = Math.max(1, edit.crop.h * height);
  const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(cutW, cutH));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(cutW * scale));
  canvas.height = Math.max(1, Math.round(cutH * scale));
  const outType = type === "image/png" ? "image/png" : "image/jpeg";
  const ctx = canvas.getContext("2d");
  if (outType === "image/jpeg") {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  ctx.translate(width / 2 - edit.crop.x * width, height / 2 - edit.crop.y * height);
  ctx.scale(edit.flipH ? -1 : 1, edit.flipV ? -1 : 1);
  ctx.rotate((edit.rotate * Math.PI) / 180);
  ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, outType, 0.92));
  if (!blob) throw new Error("The picture could not be saved. Try again.");
  return new File([blob], name, { type: outType });
}
