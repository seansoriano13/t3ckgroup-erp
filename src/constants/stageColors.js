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
 * The stage picker's three looks for each color (#1600): the current Stage solid, a past one
 * faded, one still ahead a light tint of its own color. Written whole for Tailwind, like the maps above.
 * Lime, yellow, amber and sky are bright at step 9, so their solid fill carries black text. Step 12
 * is not used for it: it flips to a pale tone in the dark theme, which would vanish on the bright fill.
 * Button's ghost and outline looks set hover:text-foreground, so each `current` also names its hover text.
 */
export const STAGE_PICKER_CLASS = {
  tomato: {
    current: "bg-tomato-9 text-white hover:bg-tomato-9 hover:text-white",
    completed: "bg-tomato-9/25 text-tomato-11 hover:bg-tomato-9/35",
    upcoming: "bg-tomato-4 text-tomato-11 hover:bg-tomato-5",
  },
  red: {
    current: "bg-red-9 text-white hover:bg-red-9 hover:text-white",
    completed: "bg-red-9/25 text-red-11 hover:bg-red-9/35",
    upcoming: "bg-red-4 text-red-11 hover:bg-red-5",
  },
  crimson: {
    current: "bg-crimson-9 text-white hover:bg-crimson-9 hover:text-white",
    completed: "bg-crimson-9/25 text-crimson-11 hover:bg-crimson-9/35",
    upcoming: "bg-crimson-4 text-crimson-11 hover:bg-crimson-5",
  },
  pink: {
    current: "bg-pink-9 text-white hover:bg-pink-9 hover:text-white",
    completed: "bg-pink-9/25 text-pink-11 hover:bg-pink-9/35",
    upcoming: "bg-pink-4 text-pink-11 hover:bg-pink-5",
  },
  plum: {
    current: "bg-plum-9 text-white hover:bg-plum-9 hover:text-white",
    completed: "bg-plum-9/25 text-plum-11 hover:bg-plum-9/35",
    upcoming: "bg-plum-4 text-plum-11 hover:bg-plum-5",
  },
  violet: {
    current: "bg-violet-9 text-white hover:bg-violet-9 hover:text-white",
    completed: "bg-violet-9/25 text-violet-11 hover:bg-violet-9/35",
    upcoming: "bg-violet-4 text-violet-11 hover:bg-violet-5",
  },
  indigo: {
    current: "bg-indigo-9 text-white hover:bg-indigo-9 hover:text-white",
    completed: "bg-indigo-9/25 text-indigo-11 hover:bg-indigo-9/35",
    upcoming: "bg-indigo-4 text-indigo-11 hover:bg-indigo-5",
  },
  blue: {
    current: "bg-blue-9 text-white hover:bg-blue-9 hover:text-white",
    completed: "bg-blue-9/25 text-blue-11 hover:bg-blue-9/35",
    upcoming: "bg-blue-4 text-blue-11 hover:bg-blue-5",
  },
  sky: {
    current: "bg-sky-9 text-black hover:bg-sky-9 hover:text-black",
    completed: "bg-sky-9/25 text-sky-11 hover:bg-sky-9/35",
    upcoming: "bg-sky-4 text-sky-11 hover:bg-sky-5",
  },
  cyan: {
    current: "bg-cyan-9 text-white hover:bg-cyan-9 hover:text-white",
    completed: "bg-cyan-9/25 text-cyan-11 hover:bg-cyan-9/35",
    upcoming: "bg-cyan-4 text-cyan-11 hover:bg-cyan-5",
  },
  teal: {
    current: "bg-teal-9 text-white hover:bg-teal-9 hover:text-white",
    completed: "bg-teal-9/25 text-teal-11 hover:bg-teal-9/35",
    upcoming: "bg-teal-4 text-teal-11 hover:bg-teal-5",
  },
  jade: {
    current: "bg-jade-9 text-white hover:bg-jade-9 hover:text-white",
    completed: "bg-jade-9/25 text-jade-11 hover:bg-jade-9/35",
    upcoming: "bg-jade-4 text-jade-11 hover:bg-jade-5",
  },
  green: {
    current: "bg-green-9 text-white hover:bg-green-9 hover:text-white",
    completed: "bg-green-9/25 text-green-11 hover:bg-green-9/35",
    upcoming: "bg-green-4 text-green-11 hover:bg-green-5",
  },
  lime: {
    current: "bg-lime-9 text-black hover:bg-lime-9 hover:text-black",
    completed: "bg-lime-9/25 text-lime-11 hover:bg-lime-9/35",
    upcoming: "bg-lime-4 text-lime-11 hover:bg-lime-5",
  },
  yellow: {
    current: "bg-yellow-9 text-black hover:bg-yellow-9 hover:text-black",
    completed: "bg-yellow-9/25 text-yellow-11 hover:bg-yellow-9/35",
    upcoming: "bg-yellow-4 text-yellow-11 hover:bg-yellow-5",
  },
  amber: {
    current: "bg-amber-9 text-black hover:bg-amber-9 hover:text-black",
    completed: "bg-amber-9/25 text-amber-11 hover:bg-amber-9/35",
    upcoming: "bg-amber-4 text-amber-11 hover:bg-amber-5",
  },
  orange: {
    current: "bg-orange-9 text-white hover:bg-orange-9 hover:text-white",
    completed: "bg-orange-9/25 text-orange-11 hover:bg-orange-9/35",
    upcoming: "bg-orange-4 text-orange-11 hover:bg-orange-5",
  },
  gold: {
    current: "bg-gold-9 text-white hover:bg-gold-9 hover:text-white",
    completed: "bg-gold-9/25 text-gold-11 hover:bg-gold-9/35",
    upcoming: "bg-gold-4 text-gold-11 hover:bg-gold-5",
  },
  brown: {
    current: "bg-brown-9 text-white hover:bg-brown-9 hover:text-white",
    completed: "bg-brown-9/25 text-brown-11 hover:bg-brown-9/35",
    upcoming: "bg-brown-4 text-brown-11 hover:bg-brown-5",
  },
  gray: {
    current: "bg-gray-9 text-white hover:bg-gray-9 hover:text-white",
    completed: "bg-gray-9/25 text-gray-11 hover:bg-gray-9/35",
    upcoming: "bg-gray-4 text-gray-11 hover:bg-gray-5",
  },
  mauve: {
    current: "bg-mauve-9 text-white hover:bg-mauve-9 hover:text-white",
    completed: "bg-mauve-9/25 text-mauve-11 hover:bg-mauve-9/35",
    upcoming: "bg-mauve-4 text-mauve-11 hover:bg-mauve-5",
  },
};

/** The picker looks for a Stage color name; a name not in the map reads as the neutral mauve. */
export const stagePickerClass = (tone) => STAGE_PICKER_CLASS[tone] ?? STAGE_PICKER_CLASS.mauve;
