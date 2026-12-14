import { CalendarSample } from "./timeOffSamples"

/**
 * Maps an item's `sample` key in content.js to the demo a reader tries: the real component fed
 * Sample Data where there is one, otherwise a small demo of the rule. The release-notes test
 * fails if an item names a key missing here, if a key here is unused, or if any demo reaches the
 * network.
 *
 * Throwaway (ADR 0030, 2026-11 amendment): a demo renders a real component where it can, but a
 * real component never changes to keep a demo working. If one breaks, delete it here and in its
 * file; its item shows as text only.
 */
export const SAMPLES = {
  // Calendar & Activities
  calendar: CalendarSample,
}

/**
 * Maps an item's `scene` key to what it plays: `{ Before, After }` for a fix, one component for a
 * change. The same test holds these to the same rules as the demos.
 */
export const SCENES = {}

/**
 * How far a reader can play with a demo. Most are live — clicks, typing and drags all work and
 * nothing saves — and the page invites the reader to try them. These are not, and must not say so:
 * "look" is locked with ReadOnly, "pictures" are screenshots.
 */
export const SAMPLE_MODE = {}
