/**
 * Style for a progress bar fill that is always full width and scaled with
 * `transform: scaleX`, so filling never changes layout. Pair it with
 * `origin-left` and a track that clips (`overflow-hidden rounded-full`).
 * Anything that is not a finite number counts as 0; the result stays in 0..1.
 */
export function fillStyle(fraction) {
  const n = Number(fraction);
  const scale = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
  return { transform: `scaleX(${scale})` };
}

/** Same as `fillStyle`, for a 0..100 percentage. */
export function fillStyleFromPercent(percent) {
  return fillStyle(Number(percent) / 100);
}

/** Classes every scaled fill shares (colour and height come from the caller). */
export const FILL_CLASS =
  "h-full w-full origin-left transition-transform duration-300 ease-out-expo";
