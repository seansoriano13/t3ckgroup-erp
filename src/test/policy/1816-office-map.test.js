/**
 * #1816 (spec #782): the office map's layout, kept only in the database.
 *
 *   every active employee reads; nobody writes the table directly
 *   only a Super Admin saves, one floor at a time, with a history line
 *   a layout that is the wrong shape or too big is refused
 *
 * The layout here is invented: a few rectangles.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { sql } from "./support/stack.js"

const rows = async (text, params) => (await sql().query(text, params)).rows
const FLOOR = 47

const layout = (extra = {}) => ({
    version: 1,
    size: [20, 10],
    ground: [[0, 0, 20, 10]],
    walls: [[0, 0, 20, 0, 1], [0, 0, 0, 10, 1, [[2, 4]]], [20, 0, 20, 10, 1, null]],
    columns: [[1, 1, 2, 2]],
    doors: [[[0, 2], [1, 2], [0, 4]]],
    dashed: [[5, 0, 5, 10]],
    rails: [[2, 5, 8, 5, null, null]],
    voids: [],
    stairs: [[1, 1, 2, 3]],
    ladder: [3, 3, 1, 2],
    items: [["chair", 4, 4], ["desk", 5, 5, 2, 1], ["something new", 6, 6]],
    rooms: [{ key: "a", name: "Room A", x: 0, y: 0, w: 10, h: 10, label: [5, 5], icon: "Box" }],
    ...extra,
})

const save = async (who, floor, value) => {
    const client = who === "anon" ? anonymousClient() : await clientFor(who)
    const { error } = await client.rpc("facility_map_save", { p_floor: floor, p_layout: value })
    return error ? { ok: false, code: error.code, message: error.message } : { ok: true }
}
const saved = async () => (await rows(`select layout, updated_by from public.facility_maps where floor = $1`, [FLOOR]))[0]
const history = () => rows(
    `select kind, actor_id, area_id, detail from public.facility_events
      where kind = 'map_saved' and detail->>'floor' = $1 order by created_at`,
    [String(FLOOR)],
)
const cleanUp = async () => {
    await sql().query(`delete from public.facility_maps where floor = $1`, [FLOOR])
    await sql().query(`delete from public.facility_events where kind = 'map_saved' and detail->>'floor' = $1`, [String(FLOOR)])
}

beforeAll(ensureCastLoaded)
beforeEach(cleanUp)
afterAll(cleanUp)

describe("saving the office map", () => {
    it("is for a Super Admin alone", async () => {
        for (const who of ["ordinary", "hr", "logistics"]) {
            expect(await save(who, FLOOR, layout()), who).toMatchObject({ ok: false, code: "42501", message: "Only Super Admins set up the office map." })
        }
        expect((await save("anon", FLOOR, layout())).ok).toBe(false)
        expect(await saved()).toBeUndefined()

        expect(await save("superAdmin", FLOOR, layout())).toEqual({ ok: true })
        expect(await saved()).toEqual({ layout: layout(), updated_by: ids.superAdmin })
    })

    it("leaves a history line with what changed, and none when nothing did", async () => {
        await save("superAdmin", FLOOR, layout())
        await save("superAdmin", FLOOR, layout())
        const more = layout()
        more.rooms.push({ key: "b", name: "Room B", x: 10, y: 0, w: 10, h: 10, label: [15, 5] })
        await save("superAdmin", FLOOR, more)

        expect((await history()).map((e) => [e.actor_id, e.area_id, e.detail])).toEqual([
            [ids.superAdmin, null, { floor: FLOOR, from: null, to: { rooms: ["Room A"] } }],
            [ids.superAdmin, null, { floor: FLOOR, from: { rooms: ["Room A"] }, to: { rooms: ["Room A", "Room B"] } }],
        ])
        expect((await saved()).layout.rooms).toHaveLength(2)
    })

    it("takes a floor from 1 to 50", async () => {
        for (const floor of [0, 51, null]) {
            expect(await save("superAdmin", floor, layout())).toMatchObject({ ok: false, code: "22023" })
        }
    })

    const bad = {
        "nothing": null,
        "a list": [],
        "another version": layout({ version: 2 }),
        "an unknown key": layout({ notes: "x" }),
        "a missing part": (() => { const { walls: _WALLS, ...rest } = layout(); return rest })(),
        "a size of one number": layout({ size: [20] }),
        "a ground that is not rectangles": layout({ ground: [[0, 0, 20]] }),
        "a wall with no thickness": layout({ walls: [[0, 0, 20, 0]] }),
        "a wall gap that is not a pair": layout({ walls: [[0, 0, 20, 0, 1, [[2]]]] }),
        "a door of two points": layout({ doors: [[[0, 2], [1, 2]]] }),
        "a column of words": layout({ columns: [["a", "b", "c", "d"]] }),
        "a huge number": layout({ stairs: [[0, 0, 1e9, 1]] }),
        "a ladder that is not a rectangle": layout({ ladder: [1, 2] }),
        "an item with no place": layout({ items: [["desk"]] }),
        "an item with no type": layout({ items: [[1, 2, 3]] }),
        "a part that is not a list": layout({ rails: {} }),
        "a room with no key": layout({ rooms: [{ name: "Room A", x: 0, y: 0, w: 1, h: 1, label: [0, 0] }] }),
        "a room with an unknown field": layout({ rooms: [{ ...layout().rooms[0], colour: "red" }] }),
        "a room with a blank name": layout({ rooms: [{ ...layout().rooms[0], name: "  " }] }),
        "a room with no label place": layout({ rooms: [{ ...layout().rooms[0], label: 1 }] }),
        "two rooms with one key": layout({ rooms: [layout().rooms[0], layout().rooms[0]] }),
        "too many walls": layout({ walls: Array.from({ length: 2001 }, () => [0, 0, 1, 0, 1]) }),
    }

    it.each(Object.keys(bad))("refuses %s", async (name) => {
        expect(await save("superAdmin", FLOOR, bad[name])).toMatchObject({ ok: false, code: "22023", message: "That is not an office map layout." })
        expect(await saved()).toBeUndefined()
    })

    it("refuses one too big to keep", async () => {
        const big = layout({ items: Array.from({ length: 1900 }, () => ["x".repeat(60), 1234.5678, 1234.5678, 1234.5678, 1234.5678]) })
        expect(await save("superAdmin", FLOOR, big)).toMatchObject({ ok: false, code: "22023", message: "That office map is too big." })
    })
})

describe("reading the office map", () => {
    it("is for every active employee, and nobody else", async () => {
        await save("superAdmin", FLOOR, layout())
        const read = async (client) => (await client.from("facility_maps").select("floor").eq("floor", FLOOR)).data ?? []
        expect(await read(await clientFor("ordinary"))).toEqual([{ floor: FLOOR }])
        expect(await read(await clientFor("deleted"))).toEqual([])
        expect(await read(anonymousClient())).toEqual([])
    })

    it("is all anyone does to the table", async () => {
        await save("superAdmin", FLOOR, layout())
        const client = await clientFor("superAdmin")
        for (const attempt of [
            client.from("facility_maps").insert({ floor: 46, layout: {} }),
            client.from("facility_maps").update({ layout: {} }).eq("floor", FLOOR),
            client.from("facility_maps").delete().eq("floor", FLOOR),
        ]) expect((await attempt).error?.code).toBe("42501")
    })
})
