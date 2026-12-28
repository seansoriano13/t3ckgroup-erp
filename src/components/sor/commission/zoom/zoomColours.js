/** White reads on these colours; the others take dark words. */
const WHITE_WORDS = new Set(["var(--indigo-9)", "var(--plum-9)"]);
/** The colour of words written on a department's own colour. */
export const inkOn = (color) => (WHITE_WORDS.has(color) ? "#fff" : "#17151c");

/** A department's colour, paler. `strength` is how much of it is left, in per cent. */
export const pale = (color, strength) => `color-mix(in oklab, ${color} ${strength}%, var(--background))`;

const TONES = { tax: "var(--mauve-5)", plain: "var(--mauve-3)", cut: "var(--mauve-6)" };

/** The fill of a piece, and the colour of the words on it. The bright one has its department's full colour. */
export function pieceColours(piece, level, index = 0) {
  if (piece.tone && piece.tone !== "bright") return { fill: TONES[piece.tone], ink: "var(--foreground)" };
  if (piece.on) return { fill: piece.color ?? level.color, ink: piece.ink ?? level.ink };
  return { fill: pale(piece.color ?? level.color, piece.color ? 24 : [30, 20][index % 2]), ink: "var(--foreground)" };
}
