/**
 * SA11 — My SOR work leaves out archived and deleted SORs for everyone on
 * them, not only for people who may read the SOR row itself.
 *
 * `ordinary` is called in by a mention (header grant, no Stage Visit yet) on
 * one SOR and has a task on another. Neither makes them Deal Team, so the old
 * plain read of `sales_opportunities` came back empty and the archived and
 * deleted SORs stayed on their list.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { makeSor, MARKER } from "./support/rows.js"

let archivedSor, deletedSor, liveSor, strangerSor
let taskId

beforeAll(async () => {
    await ensureCastLoaded()
    const svc = serviceClient()
    archivedSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    deletedSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    liveSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    strangerSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })

    for (const id of [archivedSor, liveSor]) {
        const { error } = await svc.from("sor_mention_viewers").insert({ opportunity_id: id, employee_id: ids.ordinary, granted_by: ids.dealOwner })
        if (error) throw new Error(`Seeding a mention: ${error.message}`)
    }
    const task = await svc
        .from("tasks")
        .insert({ opportunity_id: deletedSor, logged_by: ids.ordinary, task_description: `${MARKER} SA11 task`, status: "INCOMPLETE" })
        .select("id")
        .single()
    if (task.error) throw new Error(`Seeding a task: ${task.error.message}`)
    taskId = task.data.id

    const a = await svc.from("sales_opportunities").update({ archived_at: new Date().toISOString() }).in("id", [archivedSor, strangerSor])
    if (a.error) throw new Error(a.error.message)
    const d = await svc.from("sales_opportunities").update({ is_deleted: true, deleted_at: new Date().toISOString() }).eq("id", deletedSor)
    if (d.error) throw new Error(d.error.message)
})

afterAll(async () => {
    const svc = serviceClient()
    const all = [archivedSor, deletedSor, liveSor, strangerSor]
    await svc.from("tasks").delete().eq("id", taskId)
    await svc.from("sor_mention_viewers").delete().in("opportunity_id", all)
    await svc.from("sales_opportunities").delete().in("id", all)
})

const putAway = async (key, idsToCheck) => {
    const { data, error } = await (await clientFor(key)).rpc("sor_put_away_among", { p_opportunity_ids: idsToCheck })
    if (error) throw new Error(error.message)
    return [...data].sort()
}

describe("SA11: My SOR work and put-away SORs", () => {
    it("the old plain read cannot see the archived SOR for someone only mentioned on it", async () => {
        const { data } = await (await clientFor("ordinary"))
            .from("sales_opportunities")
            .select("id")
            .in("id", [archivedSor])
            .not("archived_at", "is", null)
        expect(data ?? []).toEqual([])
    })

    it("lists the archived and the deleted SOR, and not the live one", async () => {
        expect(await putAway("ordinary", [archivedSor, deletedSor, liveSor])).toEqual([archivedSor, deletedSor].sort())
    })

    it("says nothing about an SOR the caller has no link to", async () => {
        expect(await putAway("ordinary", [strangerSor])).toEqual([])
        expect(await putAway("outsider", [archivedSor, deletedSor])).toEqual([])
    })

    it("still works for the Deal Team", async () => {
        expect(await putAway("dealOwner", [archivedSor, deletedSor, liveSor, strangerSor])).toEqual([archivedSor, deletedSor, strangerSor].sort())
    })
})
