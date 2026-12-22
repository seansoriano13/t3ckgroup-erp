/**
 * The one map of Stage colors (#930). A Stage's `color` (flow_stages.color) is one
 * of these names, picked on the flow canvas; `flowStageTone` falls back to blue,
 * green, amber or mauve by the Stage's role. Wherever a Stage is drawn as a solid
 * fill (the SOR window's stage strip, its charts, the canvas color picker) the
 * class comes from here.
 *
 * Every class is spelled out in full: Tailwind ships only the classes it finds
 * written whole, so a class built from the name would render nothing, and a name
 * missing here once fell back to black (the SOR window, 2026-11-09).
 */
export const STAGE_COLOR_FILL = {
  tomato: "bg-tomato-9",
  red: "bg-red-9",
  crimson: "bg-crimson-9",
  pink: "bg-pink-9",
  plum: "bg-plum-9",
  violet: "bg-violet-9",
  indigo: "bg-indigo-9",
  blue: "bg-blue-9",
  sky: "bg-sky-9",
  cyan: "bg-cyan-9",
  teal: "bg-teal-9",
  jade: "bg-jade-9",
  green: "bg-green-9",
  lime: "bg-lime-9",
  yellow: "bg-yellow-9",
  amber: "bg-amber-9",
  orange: "bg-orange-9",
  gold: "bg-gold-9",
  brown: "bg-brown-9",
  gray: "bg-gray-9",
  // A step darker than the strip's visited Stages (mauve-8), so a mauve current Stage still stands out.
  mauve: "bg-mauve-10",
};

/** The solid fill for a Stage color name; a name not in the map reads as the neutral mauve, never black. */
export const stageColorFill = (tone) => STAGE_COLOR_FILL[tone] ?? STAGE_COLOR_FILL.mauve;

/** The small column-header dot (Board, employee matrix): every color's -9 step, written whole for Tailwind. */
export const STAGE_COLOR_DOT = {
  tomato: "bg-tomato-9",
  red: "bg-red-9",
  crimson: "bg-crimson-9",
  pink: "bg-pink-9",
  plum: "bg-plum-9",
  violet: "bg-violet-9",
  indigo: "bg-indigo-9",
  blue: "bg-blue-9",
  sky: "bg-sky-9",
  cyan: "bg-cyan-9",
  teal: "bg-teal-9",
  jade: "bg-jade-9",
  green: "bg-green-9",
  lime: "bg-lime-9",
  yellow: "bg-yellow-9",
  amber: "bg-amber-9",
  orange: "bg-orange-9",
  gold: "bg-gold-9",
  brown: "bg-brown-9",
  gray: "bg-gray-9",
  mauve: "bg-mauve-9",
};

export const stageColorDot = (tone) => STAGE_COLOR_DOT[tone] ?? STAGE_COLOR_DOT.mauve;

/**
 * The solid fill of the current Stage in the stage picker (#1600), written whole for Tailwind like the
 * maps above. Only the current Stage is filled: with a tint on every tile, nobody could tell which one
 * the deal was on. The others are neutral and keep their color as a small dot (`stageColorDot`).
 * Lime, yellow, amber and sky are bright at step 9, so their solid fill carries black text. Step 12
 * is not used for it: it flips to a pale tone in the dark theme, which would vanish on the bright fill.
 * Gray and mauve are filled at step 12, or a gray current Stage would read as one more neutral tile.
 * Button's ghost and outline looks set hover:text-foreground, so each names its hover text too.
 */
const STAGE_PICKER_CURRENT = {
  tomato: "bg-tomato-9 text-white hover:bg-tomato-9 hover:text-white",
  red: "bg-red-9 text-white hover:bg-red-9 hover:text-white",
  crimson: "bg-crimson-9 text-white hover:bg-crimson-9 hover:text-white",
  pink: "bg-pink-9 text-white hover:bg-pink-9 hover:text-white",
  plum: "bg-plum-9 text-white hover:bg-plum-9 hover:text-white",
  violet: "bg-violet-9 text-white hover:bg-violet-9 hover:text-white",
  indigo: "bg-indigo-9 text-white hover:bg-indigo-9 hover:text-white",
  blue: "bg-blue-9 text-white hover:bg-blue-9 hover:text-white",
  sky: "bg-sky-9 text-black hover:bg-sky-9 hover:text-black",
  cyan: "bg-cyan-9 text-white hover:bg-cyan-9 hover:text-white",
  teal: "bg-teal-9 text-white hover:bg-teal-9 hover:text-white",
  jade: "bg-jade-9 text-white hover:bg-jade-9 hover:text-white",
  green: "bg-green-9 text-white hover:bg-green-9 hover:text-white",
  lime: "bg-lime-9 text-black hover:bg-lime-9 hover:text-black",
  yellow: "bg-yellow-9 text-black hover:bg-yellow-9 hover:text-black",
  amber: "bg-amber-9 text-black hover:bg-amber-9 hover:text-black",
  orange: "bg-orange-9 text-white hover:bg-orange-9 hover:text-white",
  gold: "bg-gold-9 text-white hover:bg-gold-9 hover:text-white",
  brown: "bg-brown-9 text-white hover:bg-brown-9 hover:text-white",
  gray: "bg-gray-12 text-gray-1 hover:bg-gray-12 hover:text-gray-1",
  mauve: "bg-mauve-12 text-mauve-1 hover:bg-mauve-12 hover:text-mauve-1",
};

/** The picker's looks for a Stage color name; a name not in the map reads as the neutral mauve. */
export const stagePickerClass = (tone) => ({
  current: STAGE_PICKER_CURRENT[tone] ?? STAGE_PICKER_CURRENT.mauve,
  completed: "bg-mauve-5 text-mauve-11 hover:bg-mauve-6 hover:text-mauve-12",
  upcoming: "bg-mauve-3 text-mauve-11 hover:bg-mauve-4 hover:text-mauve-12",
});
