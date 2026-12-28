/** #1816: the office map's pure parts. The layout here is invented. */
import { describe, expect, it } from "vitest"
import { areasByRoom, parseOfficeMapFile, placeLabels, planTies, roomsWithoutArea, supportsWebGL, wallPieces } from "./officeMap"

const room = (key, name) => ({ key, name, x: 0, y: 0, w: 10, h: 10, label: [5, 5] })
const maps = [
  { floor: 1, layout: { rooms: [room("a", "Room A"), room("s", "Stairs")] } },
  { floor: 2, layout: { rooms: [room("b", "Room B"), room("s", "Stairs")] } },
]

describe("wallPieces", () => {
  it("is one box, half a thickness longer at each end so corners close", () => {
    expect(wallPieces([[0, 10, 20, 10, 2]])).toEqual([[-1, 9, 22, 2]])
    expect(wallPieces([[10, 0, 10, 20, 2]])).toEqual([[9, -1, 2, 22]])
  })

  it("leaves the gaps out, in any order", () => {
    expect(wallPieces([[0, 10, 30, 10, 2, [[20, 24], [5, 9]]]])).toEqual([
      [-1, 9, 6, 2],
      [9, 9, 11, 2],
      [24, 9, 7, 2],
    ])
  })

  it("takes a wall stored with no gaps as null", () => {
    expect(wallPieces([[0, 0, 4, 0, 2, null]])).toEqual([[-1, -1, 6, 2]])
  })
})

describe("areasByRoom", () => {
  const entry = (id, floor, map_room) => ({ area: { id, floor, map_room }, status: "not_yet" })

  it("ties an area to the room of its floor", () => {
    const mine = areasByRoom(1, [entry(1, 1, "s"), entry(2, 2, "s"), entry(3, 1, null), entry(4, null, "a")])
    expect([...mine].map(([key, e]) => [key, e.area.id])).toEqual([["s", 1]])
  })

  it("keeps the first in list order when two name one room", () => {
    expect(areasByRoom(1, [entry(1, 1, "a"), entry(2, 1, "a")]).get("a").area.id).toBe(1)
  })
})

describe("placeLabels", () => {
  const label = (id, x, y, extra = {}) => ({
    id, x, y, roomWidth: 200, roomHeight: 100, priority: 0,
    full: [100, 40], small: [80, 36], tiny: [28, 28], ...extra,
  })
  const modes = (labels, options) => Object.fromEntries(placeLabels(labels, { stageWidth: 900, ...options }))

  it("shows a card in a big room, a small one in a middling room, the icon in a small one", () => {
    expect(modes([
      label("big", 100, 100),
      label("middling", 400, 100, { roomWidth: 100 }),
      label("small", 700, 100, { roomWidth: 60 }),
    ])).toEqual({ big: "full", middling: "small", small: "tiny" })
  })

  it("shows icons only on a narrow stage or with both floors", () => {
    expect(modes([label("a", 100, 100)], { stageWidth: 400 })).toEqual({ a: "tiny" })
    expect(modes([label("a", 100, 100)], { iconsOnly: true })).toEqual({ a: "tiny" })
  })

  it("never lets a name cover another label: the lesser one shrinks", () => {
    expect(modes([label("a", 100, 100), label("b", 185, 100, { priority: 1 })])).toEqual({ a: "tiny", b: "full" })
    // 85 apart: two small cards clear each other where a full one would not.
    expect(modes([label("a", 100, 100), label("b", 185, 100, { priority: 1, roomWidth: 100 })])).toEqual({ a: "small", b: "small" })
  })
})

describe("supportsWebGL", () => {
  it("is false where there is none, as in the tests", () => {
    expect(supportsWebGL()).toBe(false)
  })
})

describe("parseOfficeMapFile", () => {
  it("reads one layout per floor, lowest first", () => {
    expect(parseOfficeMapFile(JSON.stringify({ floors: { 2: { rooms: [] }, 1: { rooms: [] } } }))).toEqual([
      { floor: 1, layout: { rooms: [] } },
      { floor: 2, layout: { rooms: [] } },
    ])
  })

  it.each(["not json", "{}", '{"floors":{}}', '{"floors":{"x":{"rooms":[]}}}', '{"floors":{"1":7}}'])("refuses %s", (text) => {
    expect(() => parseOfficeMapFile(text)).toThrow("That is not an office map file.")
  })
})

describe("planTies", () => {
  const area = (id, name, extra = {}) => ({ id, name, floor: null, map_room: null, active: true, ...extra })

  it("ties an area with no room to the room of the same name on its floor, case ignored", () => {
    expect(planTies([area(1, "STAIRS", { floor: 2 }), area(2, "room a", { floor: 2 })], maps)).toEqual([
      { area: expect.objectContaining({ id: 1 }), floor: 2, map_room: "s" },
    ])
  })

  it("sets the floor too when the area has none and only one room has its name", () => {
    expect(planTies([area(1, "Room b"), area(2, "Stairs")], maps)).toEqual([
      { area: expect.objectContaining({ id: 1 }), floor: 2, map_room: "b" },
    ])
  })

  it("leaves tied and retired areas alone, and gives a room to one area only", () => {
    expect(planTies([
      area(1, "Room A", { floor: 1, map_room: "s" }),
      area(2, "Room B", { active: false }),
      area(3, "Stairs", { floor: 1 }),
    ], maps)).toEqual([])
  })

  it("ties an area again when a new layout has not kept its room", () => {
    expect(planTies([area(1, "Room A", { floor: 1, map_room: "old" })], maps)).toEqual([
      { area: expect.objectContaining({ id: 1 }), floor: 1, map_room: "a" },
    ])
  })
})

describe("roomsWithoutArea", () => {
  it("lists them by floor", () => {
    expect(roomsWithoutArea([{ floor: 1, map_room: "a", active: true }, { floor: 2, map_room: "b", active: false }], maps)).toEqual([
      { floor: 1, names: ["Stairs"] },
      { floor: 2, names: ["Room B", "Stairs"] },
    ])
  })
})
