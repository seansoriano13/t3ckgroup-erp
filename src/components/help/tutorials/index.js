import { HELP_MODULES } from "../modules"
import { walk } from "../walk"

/** Every tutorial is a folder here, made by scripts/help-tutorials/build.mjs (docs/help-tutorials.md). */
const scripts = import.meta.glob("./*/script.json", { eager: true, import: "default" })
const covers = import.meta.glob("./*/cover.webp", { eager: true, import: "default" })
const recordings = import.meta.glob("./*/recording.json", { eager: true, query: "?url", import: "default" })
const voices = import.meta.glob("./*/voice.mp3", { eager: true, query: "?url", import: "default" })

export const LEVELS = { basic: "Basics", everyday: "Everyday", tricky: "Tricky cases" }

const inOrder = (a, b) => a.number.localeCompare(b.number, "en", { numeric: true })
const moduleOf = (id) => HELP_MODULES.find((module) => module.id === id)

/** A tutorial has the shape of a release reel, so the same player, comments and counts serve both. */
export const TUTORIALS = Object.entries(scripts)
  .map(([path, { lines, end, ...about }]) => {
    const folder = path.slice(0, -"script.json".length)
    const { bg, ink, name } = moduleOf(about.module)
    const script = { lines, end }
    return {
      ...about,
      id: folder.split("/")[1],
      tutorial: true,
      who: `${name} · ${LEVELS[about.level]}`,
      bg,
      ink,
      script,
      cover: covers[`${folder}cover.webp`],
      recording: recordings[`${folder}recording.json`],
      voice: voices[`${folder}voice.mp3`],
      play: walk({ script, recap: about.recap }),
    }
  })
  .sort(inOrder)
