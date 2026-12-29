/**
 * #1985: a lost SOR asks when to try again. The day is written only by its
 * functions, by the people who may mark it Lost or Reopen it, and comes due for
 * the Deal Owner, or for the head of Sales when the Deal Owner has left.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
// Other test files re-apply older guards, so this file applies the one it checks.
const MIGRATION = readFileSync("supabase/migrations/20270206120000_1985_lost_sor_try_again.sql", "utf8")
const sorIds = []
let saleTypeId, flowStageId

const day = (offset) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * 86400000))

async function ok(promise, what) {
    const { data, error } = await promise
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

async function sorFor(options = {}) {
    const id = await makeSor({ registeredBy: ids.support, dealOwnerId: ids.dealOwner, ...options })
    sorIds.push(id)
    return id
}

/** An SOR already Lost, as one from before this ticket is. */
async function lostSor(options = {}, patch = {}) {
    const id = await sorFor(options)
    await ok(
        svc().from("sales_opportunities").update({ status: "CLOSED_LOST", lost_from_status: "LEAD", lost_reason_code: "NO_BUDGET", ...patch }).eq("id", id),
        "losing it",
    )
    return id
}

const rpcAs = async (who, fn, args) => (await clientFor(who)).rpc(fn, args)
const setDay = (who, id, on) => rpcAs(who, "sor_set_try_again", { p_opportunity_id: id, p_day: on })
const dueFor = async (who) => (await ok(rpcAs(who, "sor_try_again_due"), "due")).filter((id) => sorIds.includes(id))
const dayOf = async (id) => (await ok(svc().from("sales_opportunities").select("try_again_on").eq("id", id).single(), "day")).try_again_on
const lines = async (id) =>
    (await ok(svc().from("sales_opportunity_logs").select("content, author_id, metadata").eq("opportunity_id", id).order("created_at"), "lines"))
        .filter((l) => String(l.metadata?.event).startsWith("TRY_AGAIN"))
/** The day arrives: written with nobody signed in, as time would. */
const arrive = (id) =>
    ok(svc().from("sales_opportunities").update({ try_again_on: day(0) }).eq("id", id), "arriving")

beforeAll(async () => {
    await ensureCastLoaded()
    await sql().query(MIGRATION)
    // The local database may hold no pipeline stages.
    for (const [code, sort_order, is_lost] of [["LEAD", 10, false], ["CLOSED_LOST", 120, true]]) {
        await ok(svc().from("crm_pipeline_stages").upsert({ code, label: code, sort_order, is_lost }, { onConflict: "code" }), code)
    }
    saleTypeId = (await ok(svc().from("sale_types").insert({ name: `${MARKER} Try Again` }).select("id").single(), "sale type")).id
    const flow = await ok(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")
    flowStageId = (await ok(svc().from("flow_stages").insert({ flow_id: flow.id, name: `${MARKER} Enquiry`, sort_order: 10 }).select("id").single(), "stage")).id
    await ok(
        svc().from("flow_access_settings").upsert({ flow_id: flow.id, always_sees: [{ type: "employee", id: ids.stageParticipant }] }),
        "always sees",
    )
})

afterAll(async () => {
    await svc().from("sales_opportunity_logs").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("sales_flows").delete().eq("sale_type_id", saleTypeId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("setting the day", () => {
    it("lets the Deal Owner set, change and close it, with a history line each time", async () => {
        const id = await lostSor()
        expect((await setDay("dealOwner", id, day(30))).error).toBeNull()
        expect((await setDay("dealOwner", id, day(60))).error).toBeNull()
        // The same day again is not a change.
        expect((await setDay("dealOwner", id, day(60))).error).toBeNull()
        expect((await rpcAs("dealOwner", "sor_close_for_good", { p_opportunity_id: id })).error).toBeNull()

        expect(await dayOf(id)).toBeNull()
        const history = await lines(id)
        expect(history.map((l) => l.metadata.event)).toEqual(["TRY_AGAIN_SET", "TRY_AGAIN_CHANGED", "TRY_AGAIN_CLOSED"])
        expect(history.every((l) => l.author_id === ids.dealOwner)).toBe(true)
        expect(history[1].metadata).toMatchObject({ from: day(30), to: day(60) })
        // Still Lost.
        expect((await ok(svc().from("sales_opportunities").select("status").eq("id", id).single(), "status")).status).toBe("CLOSED_LOST")
    })

    it("refuses today, the past, and an SOR that is not Lost", async () => {
        const id = await lostSor()
        expect((await setDay("dealOwner", id, day(0))).error?.message).toMatch(/after today/)
        expect((await setDay("dealOwner", id, day(-3))).error?.message).toMatch(/after today/)
        const open = await sorFor()
        expect((await setDay("dealOwner", open, day(30))).error?.message).toMatch(/Only a Lost SOR/)
    })

    it("refuses someone who may not mark it Lost or Reopen it", async () => {
        const id = await lostSor()
        for (const who of ["outsider", "ordinary"]) {
            expect((await setDay(who, id, day(30))).error?.code).toBe("42501")
            expect((await rpcAs(who, "sor_close_for_good", { p_opportunity_id: id })).error?.code).toBe("42501")
        }
        expect(await dayOf(id)).toBeNull()
    })

    it("lets someone who may move but not edit the SOR set it", async () => {
        const id = await lostSor({ saleTypeId, flowStageId })
        // A flow SOR with no Flow Snapshot is judged by its status.
        expect((await setDay("stageParticipant", id, day(30))).error).toBeNull()
        expect(await dayOf(id)).toBe(day(30))
    })

    it("refuses a direct write, even from the Deal Owner", async () => {
        const id = await lostSor()
        const { error } = await (await clientFor("dealOwner")).from("sales_opportunities").update({ try_again_on: day(30) }).eq("id", id)
        expect(error?.message).toMatch(/from the SOR itself/)
        expect(await dayOf(id)).toBeNull()
    })

    it("takes the day with Mark as Lost, and writes both lines", async () => {
        const id = await sorFor()
        const { error } = await rpcAs("dealOwner", "mark_opportunity_lost_try_again", {
            p_opportunity_id: id, p_reason_code: "NO_BUDGET", p_note: null, p_lost_stage_id: null, p_try_again_on: day(90),
        })
        expect(error).toBeNull()
        expect(await dayOf(id)).toBe(day(90))
        expect((await lines(id)).map((l) => l.metadata.event)).toEqual(["TRY_AGAIN_SET"])
    })

    it("leaves the SOR open when the day is refused", async () => {
        const id = await sorFor()
        const { error } = await rpcAs("dealOwner", "mark_opportunity_lost_try_again", {
            p_opportunity_id: id, p_reason_code: "NO_BUDGET", p_note: null, p_lost_stage_id: null, p_try_again_on: day(-1),
        })
        expect(error).not.toBeNull()
        expect((await ok(svc().from("sales_opportunities").select("status").eq("id", id).single(), "status")).status).toBe("LEAD")
    })

    it("is cleared by Reopen, with a history line", async () => {
        const id = await lostSor()
        await setDay("dealOwner", id, day(30))
        expect((await rpcAs("dealOwner", "reopen_opportunity", { p_opportunity_id: id })).error).toBeNull()
        expect(await dayOf(id)).toBeNull()
        expect((await lines(id)).map((l) => l.metadata.event)).toEqual(["TRY_AGAIN_SET", "TRY_AGAIN_CLEARED"])
    })
})

describe("on the day", () => {
    it("comes due for the Deal Owner only, and not before the day", async () => {
        const id = await lostSor()
        await setDay("dealOwner", id, day(30))
        expect(await dueFor("dealOwner")).not.toContain(id)
        await arrive(id)
        expect(await dueFor("dealOwner")).toContain(id)
        expect(await dueFor("head")).not.toContain(id)
        expect(await dueFor("support")).not.toContain(id)
    })

    it("leaves out archived, deleted and practice SORs", async () => {
        const hidden = []
        for (const patch of [{ archived_at: new Date().toISOString() }, { is_deleted: true }, { is_scratch: true }]) {
            const id = await lostSor({}, patch)
            await arrive(id)
            hidden.push(id)
        }
        const due = await dueFor("dealOwner")
        for (const id of hidden) expect(due).not.toContain(id)
    })

    it("goes to the head of Sales when the Deal Owner has left, who can act on it", async () => {
        const id = await lostSor({ dealOwnerId: ids.deleted })
        await arrive(id)
        expect(await dueFor("head")).toContain(id)
        // A team head is not the head of Sales while the department has one.
        expect(await dueFor("subHead")).not.toContain(id)

        const head = await clientFor("head")
        expect((await ok(head.from("sales_opportunities").select("id").eq("id", id), "read"))).toHaveLength(1)
        expect((await setDay("head", id, day(14))).error).toBeNull()

        // Reopen alone would leave it with the leaver, so it asks for a new Deal Owner.
        for (const who of ["head", "superAdmin"]) {
            expect((await rpcAs(who, "reopen_opportunity", { p_opportunity_id: id })).error?.hint).toBe("NEEDS_DEAL_OWNER")
        }
        const reopenWith = (who, owner) => rpcAs(who, "sor_reopen_with_owner", { p_opportunity_id: id, p_deal_owner_id: owner })
        expect((await reopenWith("head", null)).error?.message).toMatch(/still works here/)
        expect((await reopenWith("head", ids.deleted)).error?.message).toMatch(/still works here/)
        expect((await reopenWith("outsider", ids.outsider)).error?.code).toBe("42501")
        expect(await dayOf(id)).toBe(day(14))

        expect((await reopenWith("head", ids.ordinary)).error).toBeNull()
        expect(await dayOf(id)).toBeNull()
        const after = await ok(svc().from("sales_opportunities").select("status, deal_owner_id").eq("id", id).single(), "after")
        expect(after).toEqual({ status: "LEAD", deal_owner_id: ids.ordinary })
        const owner = await clientFor("ordinary")
        expect(await ok(owner.from("sales_opportunities").select("id").eq("id", id), "read")).toHaveLength(1)
        const written = await ok(svc().from("sales_opportunity_logs").select("content, author_id").eq("opportunity_id", id), "history")
        expect(written).toContainEqual({ content: 'Deal Owner changed from "Soft Deleted Employee" to "Ordinary Employee"', author_id: ids.head })
    })

    it("asks too when there is no Deal Owner at all, and not when there is one", async () => {
        const none = await lostSor({ dealOwnerId: null })
        expect((await rpcAs("head", "reopen_opportunity", { p_opportunity_id: none })).error?.hint).toBe("NEEDS_DEAL_OWNER")
        expect((await rpcAs("head", "sor_reopen_with_owner", { p_opportunity_id: none, p_deal_owner_id: ids.head })).error).toBeNull()
        const owned = await lostSor()
        expect((await rpcAs("dealOwner", "sor_reopen_with_owner", { p_opportunity_id: owned, p_deal_owner_id: ids.ordinary })).error).not.toBeNull()
    })

    it("does not give the head of Sales someone else's lost SOR, or others an orphaned one", async () => {
        const owned = await lostSor()
        expect((await setDay("head", owned, day(30))).error?.code).toBe("42501")
        const head = await clientFor("head")
        expect(await ok(head.from("sales_opportunities").select("id").eq("id", owned), "read")).toHaveLength(0)

        const orphan = await lostSor({ dealOwnerId: ids.deleted })
        for (const who of ["outsider", "subHead"]) {
            const client = await clientFor(who)
            expect(await ok(client.from("sales_opportunities").select("id").eq("id", orphan), "read")).toHaveLength(0)
            expect((await setDay(who, orphan, day(30))).error?.code).toBe("42501")
        }
    })
})

describe("the card on a Lost SOR", () => {
    it("tells the Deal Owner why, the day and that they may act", async () => {
        const id = await lostSor({}, { lost_reason: "Budget moved to next year" })
        await setDay("dealOwner", id, day(30))
        const card = await ok(rpcAs("dealOwner", "sor_try_again_card", { p_opportunity_id: id }), "card")
        expect(card).toMatchObject({ tryAgainOn: day(30), reasonCode: "NO_BUDGET", note: "Budget moved to next year", canWrite: true, tasksDone: 0 })
    })

    it("says nothing to someone without access, or on an open SOR", async () => {
        const id = await lostSor()
        expect(await ok(rpcAs("outsider", "sor_try_again_card", { p_opportunity_id: id }), "card")).toBeNull()
        const open = await sorFor()
        expect(await ok(rpcAs("dealOwner", "sor_try_again_card", { p_opportunity_id: open }), "card")).toBeNull()
    })
})
