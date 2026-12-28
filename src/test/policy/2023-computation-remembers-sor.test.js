/**
 * A saved Commission Computation remembers the SOR it was filled from (#2023). The database reads the
 * reference itself, says who gets a link, and keeps the reference when the SOR is gone.
 *
 * checkByTwo is on the Commission Management list: the full view, but no way to open dealOwner's SOR.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"

const LIST = "commission_management"
const made = []
const sors = []

const values = (over = {}) => ({
    clientName: "Sample Company",
    contractValue: 1000000,
    projectType: "CP",
    vatPercent: 12,
    withholdingPercent: 8,
    poolPercent: 1,
    departments: [{ key: "sales", name: "Sales", percent: 100, parts: [] }],
    ...over,
})
const save = async (who, over, id = null) => (await clientFor(who)).rpc("commission_save_computation", { p_id: id, p_values: values(over) })
const saved = async (who, over, id = null) => {
    const { data, error } = await save(who, over, id)
    expect(error).toBeNull()
    made.push(data)
    return data
}
const read = async (who, id) => {
    const { data, error } = await (await clientFor(who))
        .from("commission_computations")
        .select("opportunity_id, sor_reference, sor_link_id")
        .eq("id", id)
        .single()
    expect(error).toBeNull()
    return data
}
const sor = async () => {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sors.push(id)
    const { data } = await serviceClient().from("sales_opportunities").select("sor_code, serial_no").eq("id", id).single()
    return { id, reference: data.sor_code ?? `SOR-${data.serial_no}` }
}
const softDelete = async (id) => {
    const { error } = await serviceClient().from("sales_opportunities").update({ is_deleted: true }).eq("id", id)
    expect(error).toBeNull()
}

beforeAll(async () => {
    await ensureCastLoaded()
    await serviceClient().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo })
})

afterAll(async () => {
    if (made.length) await sql().query("delete from public.commission_computations where id = any($1)", [made])
    if (sors.length) await serviceClient().from("sales_opportunities").delete().in("id", sors)
    await serviceClient().from("ipas_signer_lists").delete().eq("list_key", LIST)
})

describe("the SOR of a computation", () => {
    it("is kept with the reference the database read, never the caller's", async () => {
        const a = await sor()
        const id = await saved("superAdmin", { opportunityId: a.id, sorReference: "Made up" })
        expect(await read("superAdmin", id)).toEqual({ opportunity_id: a.id, sor_reference: a.reference, sor_link_id: a.id })
    })

    it("has none unless one was sent", async () => {
        const id = await saved("superAdmin", { sorReference: "Made up" })
        expect(await read("superAdmin", id)).toEqual({ opportunity_id: null, sor_reference: null, sor_link_id: null })
    })

    it("gives someone who may not open the SOR the reference and no link", async () => {
        const a = await sor()
        const id = await saved("checkByTwo", { opportunityId: a.id })
        expect(await read("checkByTwo", id)).toMatchObject({ sor_reference: a.reference, sor_link_id: null })
        expect(await read("superAdmin", id)).toMatchObject({ sor_link_id: a.id })
    })

    it("gives no link to someone the SOR is locked for", async () => {
        const a = await sor()
        const id = await saved("superAdmin", { opportunityId: a.id })
        const request = await serviceClient().from("purchase_requests").insert({ opportunity_id: a.id }).select("id").single()
        expect(request.error).toBeNull()
        const { error } = await serviceClient().from("purchase_request_members").insert({ request_id: request.data.id, employee_id: ids.checkByTwo, side: "sales" })
        expect(error).toBeNull()

        const { data: level } = await (await clientFor("checkByTwo")).rpc("sor_access_level", { p_opportunity_id: a.id })
        expect(level).toBe("locked")
        expect(await read("checkByTwo", id)).toMatchObject({ sor_reference: a.reference, sor_link_id: null })
    })

    it("stays when a save does not send it, as from an app copy opened before the release", async () => {
        const a = await sor()
        const id = await saved("superAdmin", { opportunityId: a.id })
        await saved("superAdmin", { clientName: "Renamed Company" }, id)
        expect(await read("superAdmin", id)).toMatchObject({ opportunity_id: a.id, sor_reference: a.reference })
    })

    it("writes a swap to the history", async () => {
        const [a, b] = [await sor(), await sor()]
        const id = await saved("superAdmin", { opportunityId: a.id })
        await saved("superAdmin", { opportunityId: b.id }, id)
        const { data } = await (await clientFor("superAdmin")).from("commission_computation_events").select("changes").eq("computation_id", id).eq("action", "changed")
        expect(data).toEqual([{ changes: [{ field: "SOR", old: a.reference, new: b.reference }] }])
    })

    it("keeps the computation and drops the link when the SOR is deleted", async () => {
        const a = await sor()
        const id = await saved("superAdmin", { opportunityId: a.id })
        await softDelete(a.id)
        expect(await read("superAdmin", id)).toMatchObject({ sor_reference: a.reference, sor_link_id: null })
        await saved("superAdmin", { opportunityId: a.id, note: "Still saves" }, id)

        await serviceClient().from("sales_opportunities").delete().eq("id", a.id)
        expect(await read("superAdmin", id)).toEqual({ opportunity_id: null, sor_reference: a.reference, sor_link_id: null })
        await saved("superAdmin", { opportunityId: a.id, note: "And again" }, id)
        expect(await read("superAdmin", id)).toMatchObject({ sor_reference: a.reference })
    })

    it("is not newly linked to a deleted SOR", async () => {
        const a = await sor()
        await softDelete(a.id)
        expect((await save("superAdmin", { opportunityId: a.id })).error?.code).toBe("42501")
    })

    it("goes with a copy, also after the SOR was deleted", async () => {
        const [a, b] = [await sor(), await sor()]
        const source = await saved("superAdmin", { opportunityId: a.id })
        await softDelete(a.id)
        const soft = await saved("superAdmin", { opportunityId: a.id, copyOf: source })
        expect(await read("superAdmin", soft)).toMatchObject({ opportunity_id: a.id, sor_reference: a.reference })

        await serviceClient().from("sales_opportunities").delete().eq("id", a.id)
        const hard = await saved("superAdmin", { opportunityId: null, copyOf: source })
        expect(await read("superAdmin", hard)).toMatchObject({ opportunity_id: null, sor_reference: a.reference })

        const refilled = await saved("superAdmin", { opportunityId: b.id, copyOf: source })
        expect(await read("superAdmin", refilled)).toMatchObject({ opportunity_id: b.id, sor_reference: b.reference })
    })

    it("cannot be saved by someone without the full view", async () => {
        const a = await sor()
        expect((await save("dealOwner", { opportunityId: a.id })).error?.code).toBe("42501")
    })

    it("leaves the save's rights as they were", async () => {
        const { rows } = await sql().query(
            `select r as role, has_function_privilege(r, 'public.commission_save_computation(uuid, jsonb)', 'execute') as can
               from unnest(array['anon', 'authenticated']) r order by r`,
        )
        expect(rows).toEqual([{ role: "anon", can: false }, { role: "authenticated", can: true }])
    })
})
