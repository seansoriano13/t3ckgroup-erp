/**
 * The office map's pure parts (#1816). The layout itself is private data in facility_maps:
 * nothing here names a room or a position.
 */

const NOT_A_MAP = "That is not an office map file.";

/** Each wall `[x1, y1, x2, y2, thickness, gaps?]` as the boxes `[x, y, w, h]` left after its door gaps. */
export function wallPieces(walls) {
  return walls.flatMap(([x1, y1, x2, y2, thickness, gaps]) => {
    const upright = x1 === x2;
    const half = thickness / 2;
    const spans = [];
    let from = (upright ? y1 : x1) - half;
    for (const [start, end] of [...(gaps ?? [])].sort((a, b) => a[0] - b[0])) {
      spans.push([from, start]);
      from = end;
    }
    spans.push([from, (upright ? y2 : x2) + half]);
    return spans.map(([a, b]) => (upright ? [x1 - half, a, thickness, b - a] : [a, y1 - half, b - a, thickness]));
  });
}

/** `room key -> entry` for the list entries tied to a room of this floor; the first in list order keeps a room. */
export function areasByRoom(floor, entries) {
  const rooms = new Map();
  for (const entry of entries) {
    const { area } = entry;
    if (area.floor === floor && area.map_room && !rooms.has(area.map_room)) rooms.set(area.map_room, entry);
  }
  return rooms;
}

// A room narrower or shallower than this on screen, in pixels, gets the smaller label.
const TINY_ROOM = [74, 46];
const SMALL_ROOM = [120, 84];
const NARROW_STAGE = 520;

const overlaps = (a, b) =>
  a.w > 0 && b.w > 0 && Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;

/**
 * `id -> "full" | "small" | "tiny"`. A label is `{ id, x, y, roomWidth, roomHeight, priority,
 * full: [w, h], small: [w, h], tiny: [w, h] }`, centred on x, y. All start as icons; then, higher
 * priority first, each grows to the biggest card its room allows that covers no other label.
 */
export function placeLabels(labels, { stageWidth, iconsOnly = false }) {
  const boxOf = (label, mode) => ({ x: label.x, y: label.y, w: label[mode][0], h: label[mode][1] });
  const boxes = new Map(labels.map((l) => [l.id, boxOf(l, "tiny")]));
  const modes = new Map(labels.map((l) => [l.id, "tiny"]));
  const fits = (l, [w, h]) => l.roomWidth >= w && l.roomHeight >= h;

  if (iconsOnly || stageWidth < NARROW_STAGE) return modes;
  for (const label of [...labels].sort((a, b) => b.priority - a.priority)) {
    if (!fits(label, TINY_ROOM)) continue;
    for (const mode of fits(label, SMALL_ROOM) ? ["full", "small"] : ["small"]) {
      const box = boxOf(label, mode);
      if ([...boxes].some(([id, other]) => id !== label.id && overlaps(box, other))) continue;
      boxes.set(label.id, box);
      modes.set(label.id, mode);
      break;
    }
  }
  return modes;
}

/** Whether this device can draw the 3D model. */
export function supportsWebGL() {
  if (typeof window === "undefined" || !window.WebGL2RenderingContext) return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}

/** The upload `{ floors: { "1": layout } }` as `[{ floor, layout }]`, lowest first. The database checks each layout. */
export function parseOfficeMapFile(text) {
  let floors;
  try {
    floors = JSON.parse(text)?.floors;
  } catch {
    throw new Error(NOT_A_MAP);
  }
  const list = Object.entries(floors ?? {}).map(([floor, layout]) => ({ floor: Number(floor), layout }));
  const bad = ({ floor, layout }) => !Number.isInteger(floor) || !Array.isArray(layout?.rooms);
  if (!list.length || list.some(bad)) throw new Error(NOT_A_MAP);
  return list.sort((a, b) => a.floor - b.floor);
}

const roomKey = (floor, key) => `${floor}/${key}`;
const tiedRooms = (areas) => new Set(areas.filter((a) => a.active && a.map_room).map((a) => roomKey(a.floor, a.map_room)));

/**
 * `[{ area, floor, map_room }]`: each active area with no room, tied to the free room of its name
 * (case ignored). One with no floor takes the room's, when only one room has its name. A room that
 * a new layout no longer has does not hold its area.
 */
export function planTies(areas, maps) {
  const taken = tiedRooms(areas);
  const rooms = maps.flatMap(({ floor, layout }) => layout.rooms.map((r) => ({ floor, key: r.key, name: r.name.trim().toLowerCase() })));
  const drawn = new Set(rooms.map((r) => roomKey(r.floor, r.key)));
  const ties = [];
  for (const area of areas) {
    if (!area.active || (area.map_room && drawn.has(roomKey(area.floor, area.map_room)))) continue;
    const named = rooms.filter((r) => r.name === area.name.trim().toLowerCase() && (area.floor == null || r.floor === area.floor));
    if (named.length !== 1 || taken.has(roomKey(named[0].floor, named[0].key))) continue;
    taken.add(roomKey(named[0].floor, named[0].key));
    ties.push({ area, floor: named[0].floor, map_room: named[0].key });
  }
  return ties;
}

/** `[{ floor, names }]`: the drawn rooms no active area is tied to. */
export function roomsWithoutArea(areas, maps) {
  const taken = tiedRooms(areas);
  return maps
    .map(({ floor, layout }) => ({ floor, names: layout.rooms.filter((r) => !taken.has(roomKey(floor, r.key))).map((r) => r.name) }))
    .filter((f) => f.names.length);
}
