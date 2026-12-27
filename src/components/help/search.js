import { HELP_MODULES } from "./modules";

const words = (text) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9]+/g) ?? [];
const FILLER = new Set(
  "a an and are at can do does for how i in is it my of on the to what when where who why with".split(
    " ",
  ),
);
const nameOf = Object.fromEntries(
  HELP_MODULES.map(({ id, name }) => [id, name]),
);

/** Each place a word can be found, and what a hit there is worth: the question itself counts most. */
const places = (tutorial) => [
  [words(tutorial.title), 6],
  [words(nameOf[tutorial.module]), 3],
  [words(tutorial.steps.join(" ")), 2],
  [words(tutorial.script.lines.map((line) => line.text).join(" ")), 1],
];

/** The tutorials that hold every word asked for, the closest first. A word also matches as the start of a longer one. */
export function searchTutorials(tutorials, query) {
  const all = words(query);
  const asked = all.filter((word) => !FILLER.has(word));
  const wanted = asked.length ? asked : all;
  if (wanted.length === 0) return [];
  return tutorials
    .map((tutorial) => {
      const found = places(tutorial);
      const scores = wanted.map((word) =>
        Math.max(
          ...found.map(([list, worth]) =>
            list.some((w) => w.startsWith(word)) ? worth : 0,
          ),
        ),
      );
      return {
        tutorial,
        score: scores.includes(0) ? 0 : scores.reduce((a, b) => a + b, 0),
      };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ tutorial }) => tutorial);
}
