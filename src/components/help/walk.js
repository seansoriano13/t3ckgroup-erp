/**
 * Plays a help tutorial from its script.json, so a tutorial is words and names, not code. Each spoken
 * line carries what happens while it is said, in `do`:
 *
 *   { "show": "form" }                              a recorded screen (`how`: up, side, down)
 *   { "tap": "Log Task", "then": "form" }           a finger, and the screen it opens (`look`: where on it)
 *   { "ring": "Your balance" }                      a ring around it, the rest dimmed, until the next move
 *   { "look": "Reason" }                            the camera only
 *   { "wide": true }                                the whole phone
 *   { "person": "Hugo, department head" }           whose phone it is, until the next person
 *   { "rows": [["SIL", "Paid leave"]], "on": [] }   rows that arrive one by one, in place of the phone
 *
 * A thing on a screen is named by its text ("Log*" starts with it, "css:input" is a selector, a list is
 * the box around them all). When two say the same, the last one counts, or the first with "first:". Moves share the line's time evenly; `on` ties one to the word it goes with.
 * How to make one: docs/help-tutorials.md.
 */
import { closingSteps } from "@/components/release-notes/reels/art";
import { timedWords } from "@/components/release-notes/reels/captions";
import { EASE } from "@/components/release-notes/reels/stage";

const PHONE_HEIGHT = 844;
const TOP = { y: 0, h: 330 };
const PEOPLE = ["#8e4ec6", "#c2410c", "#0f766e", "#1d4ed8"];
const plain = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export const named = (what) => {
  if (Array.isArray(what)) return what.map(named);
  if (what.startsWith("css:")) return what.slice(4);
  if (what.startsWith("first:"))
    return Object.assign(named(what.slice(6)), { first: true });
  const open = what.endsWith("*");
  const words = (open ? what.slice(0, -1) : what).replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
  return new RegExp(`^${words}${open ? "" : "$"}`, "i");
};

/** When each move of a line happens, in seconds. */
export function momentsOf(line) {
  const moves = line.do ?? [];
  const words = timedWords(line);
  let from = 0;
  return moves.map((move, i) => {
    if (typeof move.on === "string") {
      const at = words.findIndex(
        (word, n) => n >= from && plain(word.text) === plain(move.on),
      );
      if (at < 0) throw new Error(`"${move.on}" is not said in "${line.text}"`);
      from = at;
      return words[at].at;
    }
    return line.at + (line.dur * (i + 0.45)) / moves.length;
  });
}

/** Where the camera stands to show a box: as close as the box allows, without leaving the phone. */
export function aimAt({ y, h }, closest = 2.6) {
  const zoom = Math.max(1.75, Math.min(closest, 1000 / Math.max(h, 1)));
  const top = Math.min(
    500,
    Math.max(990 - (y + h / 2) * zoom, 1600 - PHONE_HEIGHT * zoom),
  );
  return { zoom: +zoom.toFixed(2), y, to: top + y * zoom };
}

const rowsArt = (rows) =>
  `<div class="rows">${rows.map(([name, words, color]) => `<div${color ? ` style="--dot:${color}"` : ""}>${color ? "<i></i>" : ""}<p><b>${name}</b>${words ? `<span>${words}</span>` : ""}</p></div>`).join("")}</div>`;

export function walk({ script, recap }) {
  return ({
    finish,
    art,
    phone,
    camera,
    show,
    tap,
    ring,
    person,
    find,
    animate,
  }) => {
    const { lines, end } = script;
    let screen = null;
    let free = 0; // when the camera is still again
    let away = false; // the phone has stepped aside for rows
    let people = null;

    const aim = (box, at, closest) => {
      const { zoom, y, to } = aimAt(box, closest);
      const from = Math.max(at, free);
      camera(from, 0.75, 195, y, zoom, to);
      free = from + 0.75;
    };
    const back = (at) => {
      if (away) phone({ back: at });
      away = false;
    };

    phone({ enter: 0.05 });
    lines.forEach((line, i) => {
      const times = momentsOf(line);
      const until = i + 1 < lines.length ? lines[i + 1].at : end;
      (line.do ?? []).forEach((move, m) => {
        const at = times[m];
        const next = Math.min(times[m + 1] ?? Infinity, until + 0.1);
        if (move.person) {
          if (people) person(people.name, people.color, people.at, at);
          people = {
            name: move.person,
            color: PEOPLE[(people?.n ?? -1) + 1] ?? PEOPLE[0],
            n: (people?.n ?? -1) + 1,
            at,
          };
        }
        // A new page or window is seen from its top, unless the script says where to look or the next move is close
        // behind. A plain `show` is the same page a moment later, so the camera stays.
        const enter = (name, from) => {
          screen = name;
          if (move.look)
            return aim(find(name, named(move.look)), from, move.zoom);
          return (move.how || move.tap) && next - from > 1.4
            ? aim(TOP, from)
            : undefined;
        };
        if (move.show) {
          const first = !screen;
          back(at);
          show(move.show, first ? 0 : at, move.how);
          if (!first) enter(move.show, at);
          else screen = move.show;
        }
        if (move.wide) aim({ y: 0, h: PHONE_HEIGHT }, at);
        if (move.tap) {
          const what = named(move.tap);
          back(at - 1);
          aim(find(screen, what), at - 0.95, move.zoom);
          tap(screen, what, Math.max(at, free + 0.1), move.across);
          if (move.then) {
            const opens = Math.max(at, free + 0.1) + 0.2;
            show(move.then, opens, move.how);
            enter(move.then, opens);
          }
        }
        if (move.ring) {
          const what = named(move.ring);
          back(at - 0.6);
          aim(find(screen, what, move.up), at - 0.55, move.zoom);
          ring(
            screen,
            what,
            Math.max(at, free - 0.15),
            Math.max(next - 0.2, at + 1.1),
            { up: move.up, pad: move.pad },
          );
        }
        if (move.look && !move.show && !move.tap) {
          back(at - 0.6);
          aim(find(screen, named(move.look)), Math.max(at - 0.3, 0), move.zoom);
        }
        if (move.rows) {
          if (!away) phone({ out: at - 0.35 });
          away = true;
          const el = art(
            rowsArt(move.rows),
            at - 0.15,
            move.keep ? undefined : until - 0.2,
          );
          const words = timedWords(line);
          const said = (move.says ?? []).map(
            (word) => words.find((w) => plain(w.text) === plain(word))?.at,
          );
          el.querySelectorAll(".rows>div").forEach((row, r) =>
            animate(
              row,
              [
                { opacity: 0, transform: "translateY(50px)" },
                { opacity: 1, transform: "none" },
              ],
              said[r] ?? at + (r * (finish(i) - at)) / move.rows.length,
              0.45,
              EASE.out,
            ),
          );
        }
      });
      if (line.recap) {
        const at = line.at - 0.2;
        if (!away) phone({ out: at });
        away = true;
        closingSteps(
          { art, animate },
          recap,
          at,
          recap.map((_, r) => line.at + (r * line.dur) / recap.length),
        );
      }
    });
    if (people)
      person(
        people.name,
        people.color,
        people.at,
        lines.find((line) => line.recap)?.at ?? end,
      );
  };
}
