/**
 * Commission Computations (the Computation tab): only the full view (ADR 0065) reads, saves and
 * deletes them, a save keeps its own rates and shares, and every write leaves a history line.
 *
 * checkByTwo is on the Commission Management list.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const LIST = "commission_management"
const made = []
const FULL = ["superAdmin", "finance", "checkByTwo"]
const OTHERS = ["ordinary", "hr", "head", "dealOwner", "logistics"]

const values = (over = {}) => ({
    clientName: "  Sample Company  ",
    projectTitle: "Sample project",
    contractValue: 1000000,
    projectType: "CP",
    vatPercent: 12,
    withholdingPercent: 8,
    poolPercent: 1,
    collectedOn: "2026-11-03",
    departments: [
        {
            key: "sales",
            name: "Sales",
            percent: 50,
            parts: [
                { key: "deal_owner", label: "Deal Owner", percent: 60, names: [" Agent One ", ""] },
                { key: "sales_director", label: "Sales Director", percent: 40 },
            ],
        },
        { key: "human_resources", name: "Human Resources", percent: 50, parts: [{ label: "Department Reserve Fund", percent: 10, fund: true, names: ["Nobody"] }] },
    ],
    ...over,
})
const save = async (who, over, id = null) => (await clientFor(who)).rpc("commission_save_computation", { p_id: id, p_values: values(over) })
const saved = async (who, over) => {
    const { data, error } = await save(who, over)
    expect(error).toBeNull()
    made.push(data)
    return data
}
const remove = async (who, id) => (await clientFor(who)).rpc("commission_delete_computation", { p_id: id })
const read = async (who, id) => (await (await clientFor(who)).from("commission_computations").select("*").eq("id", id)).data ?? []
const history = async (who, id) =>
    (await (await clientFor(who)).from("commission_computation_events").select("*").eq("computation_id", id).order("created_at")).data ?? []

beforeAll(async () => {
    await ensureCastLoaded()
    await serviceClient().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo })
})

afterAll(async () => {
    if (made.length) await sql().query("delete from public.commission_computations where id = any($1)", [made])
    await serviceClient().from("ipas_signer_lists").delete().eq("list_key", LIST)
})

describe("who", () => {
    it.each(FULL)("%s saves, reads and deletes one", async (who) => {
        const id = await saved(who)
        expect(await read(who, id)).toHaveLength(1)
        expect((await remove(who, id)).error).toBeNull()
        expect(await read(who, id)).toEqual([])
    })

    it.each(OTHERS)("%s can do none of it, and sees no history", async (who) => {
        const id = await saved("superAdmin")
        expect((await save(who)).error?.code).toBe("42501")
        expect((await save(who, { note: "Changed" }, id)).error?.code).toBe("42501")
        expect((await remove(who, id)).error?.code).toBe("42501")
        expect(await read(who, id)).toEqual([])
        expect(await history(who, id)).toEqual([])
    })

    it("a visitor reaches nothing", async () => {
        const client = anonymousClient()
        expect((await client.rpc("commission_save_computation", { p_id: null, p_values: values() })).error).not.toBeNull()
        expect((await client.from("commission_computations").select("id")).error).not.toBeNull()
    })

    it("not even the full view writes the tables directly", async () => {
        const id = await saved("superAdmin")
        const client = await clientFor("superAdmin")
        expect((await client.from("commission_computations").update({ note: "x" }).eq("id", id)).error).not.toBeNull()
        expect((await client.from("commission_computations").delete().eq("id", id)).error).not.toBeNull()
        expect((await client.from("commission_computation_events").delete().eq("computation_id", id)).error).not.toBeNull()
    })

    it("keeps the helpers to the database", async () => {
        const client = await clientFor("superAdmin")
        expect((await client.rpc("_commission_computation_shares", { p_departments: [] })).error).not.toBeNull()
    })
})

describe("what is kept", () => {
    it("trims names, drops blanks, and never puts a person on a fund", async () => {
        const [row] = await read("superAdmin", await saved("superAdmin"))
        expect(row).toMatchObject({ client_name: "Sample Company", contract_value: 1000000, vat_percent: 12, created_by: ids.superAdmin, released_on: null })
        expect(row.departments[0].parts[0].names).toEqual(["Agent One"])
        expect(row.departments[1].parts[0]).toMatchObject({ fund: true, names: [] })
    })

    it("gives each one its own number", async () => {
        const [a] = await read("superAdmin", await saved("superAdmin"))
        const [b] = await read("superAdmin", await saved("superAdmin"))
        expect(b.number).toBeGreaterThan(a.number)
    })

    it.each([
        ["no client", { clientName: " " }, /client/i],
        ["no amount", { contractValue: 0 }, /contract value/i],
        ["no Project Type", { projectType: null }, /Project Type/],
        ["a rate over 100", { poolPercent: 101 }, /0 to 100/],
        ["no shares", { departments: [] }, /no department shares/],
        ["departments over 100", { departments: [{ name: "A", percent: 60 }, { name: "B", percent: 60 }] }, /100% or less/],
        ["positions over 100", { departments: [{ name: "A", percent: 60, parts: [{ label: "x", percent: 60 }, { label: "y", percent: 60 }] }] }, /more than 100%/],
    ])("refuses %s", async (_what, over, message) => {
        const { error } = await save("superAdmin", over)
        expect(error?.code).toBe("22023")
        expect(error.message).toMatch(message)
    })
})

describe("history", () => {
    it("says who made it, what changed from what to what, and who deleted it", async () => {
        const id = await saved("superAdmin")
        const departments = values().departments
        departments[0].parts[0].names = ["Agent Two"]
        expect((await save("finance", { contractValue: 2000000.5, releasedOn: "2026-12-01", departments }, id)).error).toBeNull()
        expect((await remove("checkByTwo", id)).error).toBeNull()

        const [created, changed, deleted] = await history("superAdmin", id)
        expect(created).toMatchObject({ action: "created", actor_id: ids.superAdmin, changes: [] })
        expect(changed).toMatchObject({ action: "changed", actor_id: ids.finance })
        expect(changed.changes).toEqual([
            { field: "Contract value", old: "₱1,000,000.00", new: "₱2,000,000.50" },
            { field: "Date released", old: null, new: "Dec 1, 2026" },
            { field: "Sales: Deal Owner", old: "60%, Agent One", new: "60%, Agent Two" },
        ])
        expect(deleted).toMatchObject({ action: "deleted", actor_id: ids.checkByTwo })
    })

    it("adds no line when nothing changed", async () => {
        const id = await saved("superAdmin")
        expect((await save("superAdmin", {}, id)).error).toBeNull()
        expect(await history("superAdmin", id)).toHaveLength(1)
    })

    it("refuses to change or delete one that is already deleted", async () => {
        const id = await saved("superAdmin")
        await remove("superAdmin", id)
        expect((await save("superAdmin", {}, id)).error?.code).toBe("P0002")
        expect((await remove("superAdmin", id)).error?.code).toBe("P0002")
    })
})
