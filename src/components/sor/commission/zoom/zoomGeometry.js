// Where the pieces of the commission zoom sit, as shares of the height (0 to 1). Pure.

/** The least a piece takes on the narrow layout, so a finger can press it. */
const FINGER = 0.11;

/** Lifts pieces too small to press and takes the room from the big ones. The amounts are not touched. */
export function roomy(pieces) {
  if (pieces.length < 2) return pieces;
  const least = Math.min(FINGER, 0.8 / pieces.length);
  const sizes = pieces.map((p) => p.to - p.from);
  const over = sizes.reduce((sum, x) => sum + Math.max(0, x - least), 0);
  const need = sizes.reduce((sum, x) => sum + Math.max(0, least - x), 0);
  let at = 0;
  return pieces.map((p, i) => {
    const size = sizes[i] <= least ? least : sizes[i] - (need * (sizes[i] - least)) / over;
    const from = at;
    at += size;
    return { ...p, from, to: at };
  });
}

/**
 * The narrow layout at `at`: 0 is the contract, 3 the person, and anything between is on its way. Moving
 * in, the bright piece grows until it fills the space while its own level comes up inside it.
 * Gives the blocks to draw: `{ level, piece, top, height, opacity }`, only those in view.
 */
export function zoomFrame(levels, at) {
  // The contract is drawn to scale: its pool is a line with a label.
  const drawn = levels.map((level, i) => (i === 0 ? level.pieces : roomy(level.pieces)));
  const from = Math.min(levels.length - 1, Math.floor(at + 1e-6));
  const t = at - from;
  const blocks = (level, place, opacity = 1) =>
    drawn[level]
      .map((piece) => ({ level, piece, top: place(piece.from), height: place(piece.to) - place(piece.from), opacity }))
      .filter((b) => b.height > 0 && b.top < 1 && b.top + b.height > 0);
  const open = t > 1e-6 && drawn[from].find((p) => p.on);
  if (!open) return blocks(from, (y) => y);

  const size = open.to - open.from;
  // The window on the level: it shrinks from all of it to the bright piece, at an even speed to the eye.
  const height = Math.exp(Math.log(size) * t);
  const top = size < 1 ? (open.from / (1 - size)) * (1 - height) : 0;
  const place = (y) => (y - top) / height;
  return [
    ...blocks(from, place),
    ...blocks(from + 1, (y) => place(open.from + y * size), Math.max(0, Math.min(1, (t - 0.35) / 0.5))),
  ];
}

/** The bright piece of the first three levels, as `[from, to, from, to, …]`: what moves on the wide layout. */
export const brightSpans = (levels) =>
  levels.slice(0, 3).flatMap((level) => {
    const on = level.pieces.find((p) => p.on);
    return [on.from, on.to];
  });

/** The first slice with `room` pixels for a department's name, as `{ y, bright }`, so no line runs through the words. Null when there is none. */
export function labelPlace(slices, height, room) {
  const slice = slices.find((s) => (s.to - s.from) * height >= room);
  return slice ? { y: slice.from * height, bright: slice.on } : null;
}

/** The first text that fits `width` pixels at `size` pixels bold, or null. */
export const fitting = (texts, width, size) => texts.find((t) => t.length * size * 0.56 <= width) ?? null;

/** The same, but never without a word: the shortest one is cut off where the box ends. */
export const fittingOrCut = (texts, width, size) => fitting(texts, width, size) ?? `${texts.at(-1).slice(0, Math.max(1, Math.floor(width / (size * 0.56)) - 1)).trimEnd()}…`;
