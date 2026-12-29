/**
 * #1987: a page for each client.
 *
 *   client_companies        one record per client, linked from the SOR by the database: by Odoo partner, else by
 *                           the exact text typed. Read only through functions.
 *   client_company_page     worked out from the SORs the caller may open; amounts only where they see the value.
 *   client_company_merge    Super Admins only.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const DAY = 86_400_000
const run = Date.now()
const sorIds = []
const companyIds = new Set()
let saleTypeId, flowId, deliveryStageId, lostStageId, retentionStageId, retentionFieldId, snapshotId

async function ok(promise, what) {
    const { data, error } = await promise
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const one = async (query, what) => (await ok(query.select("id").single(), what)).id

const sorRow = async (id) => ok(svc().from("sales_opportunities").select("*").eq("id", id).single(), "SOR")
const set = (id, patch) => ok(svc().from("sales_opportunities").update(patch).eq("id", id), "update SOR")
const companyOf = async (id) => (await sorRow(id)).client_company_id
const name = (who) => `${MARKER} ${who} ${run}`

async function sorFor(companyName, { patch, ...options } = {}) {
    const id = await makeSor({ registeredBy: ids.support, dealOwnerId: ids.dealOwner, companyName, ...options })
    sorIds.push(id)
    if (patch) await set(id, patch)
    const company = await companyOf(id)
    if (company) companyIds.add(company)
    return id
}

const page = async (who, companyId, args = {}) =>
    ok((await clientFor(who)).rpc("client_company_page", { p_company_id: companyId, ...args }), "page")
const merge = async (who, loser, winner) =>
    (await clientFor(who)).rpc("client_company_merge", { p_loser: loser, p_winner: winner })
const events = async (companyId) =>
    (await sql().query("select event, actor_id, content, details from public.client_company_events where company_id = $1 order by created_at", [companyId])).rows

beforeAll(async () => {
    await ensureCastLoaded()
    // The local database may hold no pipeline stages.
    for (const [code, sort_order, is_lost] of [["LEAD", 10, false], ["CLOSED_LOST", 120, true], ["CLOSED_WON", 110, false]]) {
        await ok(svc().from("crm_pipeline_stages").upsert({ code, label: { LEAD: "Lead", CLOSED_LOST: "Lost", CLOSED_WON: "Won" }[code], sort_order, is_lost }, { onConflict: "code" }), code)
    }
    saleTypeId = await one(svc().from("sale_types").insert({ name: `${MARKER} Client Page ${run}` }), "sale type")
    flowId = await one(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }), "flow")
    const stage = (label, sort_order, extra = {}) =>
        one(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} ${label}`, sort_order, ...extra }), label)
    deliveryStageId = await stage("Delivery", 10)
    retentionStageId = await stage("Retention", 20)
    lostStageId = await stage("Lost", 30, { is_terminal: true, terminal_outcome: "lost" })
    retentionFieldId = await one(
        svc().from("flow_stage_fields").insert({
            stage_id: retentionStageId, label: "Retention release date", source: "custom", field_type: "date",
            is_required: false, show_on_calendar: true, retention_release: true,
        }),
        "field",
    )
    snapshotId = await one(
        svc().from("flow_snapshots").insert({
            flow_id: flowId,
            version: 9401,
            snapshot_data: {
                wonStageId: deliveryStageId,
                stages: [
                    { id: deliveryStageId, is_terminal: false },
                    { id: retentionStageId, is_terminal: false },
                    { id: lostStageId, is_terminal: true, terminal_outcome: "lost" },
                ],
                edges: [{ from_stage_id: deliveryStageId, to_stage_id: retentionStageId }],
                conditions: [{ stage_id: deliveryStageId, kind: "deadline", config: { days: 10 } }],
            },
        }),
        "snapshot",
    )
})

afterAll(async () => {
    await svc().from("sor_stage_field_values").delete().in("opportunity_id", sorIds)
    await sql().query("delete from public.commission_release_conditions where opportunity_id = any($1)", [sorIds])
    await sql().query("delete from public.sor_retention where opportunity_id = any($1)", [sorIds])
    await svc().from("sales_opportunity_logs").delete().in("opportunity_id", sorIds)
    await svc().from("sor_stage_visits").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await sql().query("delete from public.client_companies where id = any($1) or merged_into = any($1)", [[...companyIds]])
    await svc().from("flow_snapshots").delete().eq("flow_id", flowId)
    await svc().from("flow_stage_fields").delete().eq("stage_id", retentionStageId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("which record an SOR belongs to", () => {
    it("shares one for the same text, keeps different text apart, and writes a history line", async () => {
        const a = await sorFor(name("Northwind"))
        const b = await sorFor(name("Northwind"))
        const c = await sorFor(`${name("Northwind")}, Inc.`)
        expect(await companyOf(a)).toBe(await companyOf(b))
        expect(await companyOf(c)).not.toBe(await companyOf(a))
        expect((await events(await companyOf(a))).map((e) => e.event)).toEqual(["created"])
    })

    it("follows the Odoo partner when there is one, not the text", async () => {
        const partner = run % 1_000_000_000
        const a = await sorFor(name("Partnered"), { patch: { odoo_partner_id: partner } })
        const b = await sorFor(name("Partnered Trading"), { patch: { odoo_partner_id: partner } })
        const typed = await sorFor(name("Partnered"))
        expect(await companyOf(a)).toBe(await companyOf(b))
        expect(await companyOf(typed)).not.toBe(await companyOf(a))
    })

    it("has none for a practice or Retail SOR, and nobody can type it", async () => {
        const id = await sorFor(name("Contoso"))
        const other = await companyOf(await sorFor(name("Fabrikam")))
        const mine = await companyOf(id)
        await set(id, { client_company_id: other })
        expect(await companyOf(id)).toBe(mine)
        await set(id, { is_scratch: true })
        expect(await companyOf(id)).toBeNull()
        await set(id, { is_scratch: false, client_name: name("Fabrikam") })
        expect(await companyOf(id)).toBe(other)
    })

    it("keeps the records themselves closed to direct reads", async () => {
        const client = await clientFor("superAdmin")
        expect((await client.from("client_companies").select("id")).error?.code).toBe("42501")
        expect((await client.from("client_company_events").select("id")).error?.code).toBe("42501")
        expect((await anonymousClient().rpc("client_company_page", { p_company_id: ids.dealOwner })).error).not.toBeNull()
    })
})

describe("client_company_page", () => {
    let company, open, lost, hidden, practice

    beforeAll(async () => {
        const client = name("Adventure Works")
        open = await sorFor(client, { patch: { contact_person: "Dana Cruz" } })
        lost = await sorFor(client, { patch: { status: "CLOSED_LOST", lost_reason_code: "NO_BUDGET" } })
        hidden = await sorFor(client, { dealOwnerId: ids.hr, registeredBy: ids.hr })
        practice = await sorFor(client, { patch: { is_scratch: true } })
        company = await companyOf(open)
    })

    it("counts and lists only the SORs the caller may open, lost with reasons, practice out", async () => {
        const mine = await page("dealOwner", company)
        expect(mine.sorCount).toBe(2)
        expect(mine.rows.map((r) => r.id)).toEqual([open])
        expect(mine.totals.open).toMatchObject({ count: 1, hidden: 0 })
        expect(Number(mine.totals.open.amount)).toBe(125000)
        // An SOR with no Sales Flow reads with its stage's label, not its code.
        expect(mine.rows[0].stageName).toBe("Lead")
        expect(mine.contacts).toEqual([{ name: "Dana Cruz", sorCount: 1 }])
        expect(mine).not.toHaveProperty("duplicates")

        const gone = await page("dealOwner", company, { p_list: "lost" })
        expect(gone.rows.map((r) => [r.id, r.lostReasonCode])).toEqual([[lost, "NO_BUDGET"]])

        const all = await page("superAdmin", company)
        expect(all.sorCount).toBe(3)
        expect(all.rows.map((r) => r.id).sort()).toEqual([open, hidden].sort())
        expect(all.rows.map((r) => r.id)).not.toContain(practice)
    })

    it("tells someone with no access to any of them nothing, not even the name", async () => {
        expect(await page("ordinary", company)).toBeNull()
        expect(await page("deleted", company)).toBeNull()
    })

    it("leaves the amount out for someone who only takes part in a Stage", async () => {
        await set(open, { sale_type_id: saleTypeId, flow_stage_id: deliveryStageId })
        const visit = await ok(svc().from("sor_stage_visits").select("id").eq("opportunity_id", open).limit(1).single(), "visit")
        await ok(
            svc().from("sor_stage_participants").insert({
                opportunity_id: open, employee_id: ids.stageParticipant, source: "action", opened_visit_id: visit.id,
                until_rule: "stage_left",
            }),
            "participant",
        )
        const seen = await page("stageParticipant", company)
        expect(seen.rows.map((r) => r.id)).toEqual([open])
        expect(seen.rows[0].amount).toBeNull()
        expect(seen.totals.open).toMatchObject({ count: 1, amount: null, hidden: 1 })
        expect(JSON.stringify(seen.totals)).not.toContain("125000")
        await svc().from("sor_stage_participants").delete().eq("opportunity_id", open)
    })

    it("pages fifty SORs", async () => {
        const client = name("Fifty")
        const first = await sorFor(client)
        const id = await companyOf(first)
        const made = await ok(
            svc().from("sales_opportunities").insert(Array.from({ length: 49 }, (_, i) => ({
                registered_by: ids.support, deal_owner_id: ids.dealOwner, lead_source: "REFERRAL", client_name: client,
                project_title: `${MARKER} Project ${i}`, expected_value: 100, status: "LEAD",
            }))).select("id"),
            "49 SORs",
        )
        sorIds.push(...made.map((r) => r.id))
        const a = await page("dealOwner", id, { p_page_size: 20 })
        const c = await page("dealOwner", id, { p_page_size: 20, p_page: 3 })
        expect(a.sorCount).toBe(50)
        expect(a.rows).toHaveLength(20)
        expect(c.rows).toHaveLength(10)
        expect(a.totals.open.count).toBe(50)
    })
})

describe("delivered and still owed", () => {
    let company, late, pending

    async function wonSor(client, { enteredDaysAgo, leftDaysAgo }) {
        const id = await sorFor(client, { saleTypeId, flowStageId: deliveryStageId })
        await set(id, { flow_snapshot_id: snapshotId })
        await svc().from("sor_stage_visits").delete().eq("opportunity_id", id)
        const at = (days) => new Date(Date.now() - days * DAY).toISOString()
        const visitId = await one(
            svc().from("sor_stage_visits").insert({
                opportunity_id: id, flow_stage_id: deliveryStageId, flow_snapshot_id: snapshotId, sequence: 1,
                entered_at: at(enteredDaysAgo), left_at: leftDaysAgo === undefined ? null : at(leftDaysAgo),
            }),
            "visit",
        )
        return { id, visitId }
    }

    const day = (offset) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * DAY))

    beforeAll(async () => {
        const client = name("Tailspin")
        // Due 20 - 10 = 10 days ago, left 7 days ago: 3 days late.
        late = await wonSor(client, { enteredDaysAgo: 20, leftDaysAgo: 7 })
        pending = await wonSor(client, { enteredDaysAgo: 2 })
        company = await companyOf(late.id)
    })

    it("lists a delivered SOR with its deadline and day, and the other as not finished", async () => {
        const delivered = await page("dealOwner", company, { p_list: "delivered" })
        expect(delivered.rows).toMatchObject([{ id: late.id, deadline: day(-10), deliveredOn: day(-7) }])
        const owed = await page("dealOwner", company, { p_list: "deliveries" })
        expect(owed.rows).toMatchObject([{ id: pending.id, deadline: day(8), deliveredOn: null }])
        expect(delivered.totals.won.count).toBe(2)
    })

    it("counts a collection as owed until Full Collection is ticked, and retention money until it is in", async () => {
        let seen = await page("dealOwner", company, { p_list: "collections" })
        expect(seen.totals.collections.count).toBe(2)

        await ok(
            svc().from("commission_release_conditions").insert({
                opportunity_id: late.id, condition: "full_collection", collected_on: day(-1), ticked_by: ids.finance,
                amount: 5000,
            }),
            "collected",
        )
        await ok(
            svc().from("sor_stage_field_values").insert({
                opportunity_id: late.id, stage_visit_id: late.visitId, field_id: retentionFieldId, value: day(30),
            }),
            "release date",
        )
        seen = await page("dealOwner", company, { p_list: "retention" })
        expect(seen.totals.collections.count).toBe(1)
        expect(seen.rows).toMatchObject([{ id: late.id, releaseDate: day(30) }])
        // The amount kept back is for those who see commission money in full.
        expect(seen.rows[0].amount).toBeNull()
        const full = await page("superAdmin", company, { p_list: "retention" })
        expect(Number(full.rows[0].amount)).toBe(5000)
    })

    it("drops retention money marked collected", async () => {
        // Without a Warranty Hold, the collected day of #1986 is the record.
        await sql().query("update public.commission_release_conditions set amount = null where opportunity_id = $1", [late.id])
        expect((await page("superAdmin", company, { p_list: "retention" })).totals.retention.count).toBe(1)
        await ok((await clientFor("superAdmin")).rpc("sor_retention_collected", { p_opportunity_id: late.id, p_collected_on: day(0) }), "collect")
        expect((await page("superAdmin", company, { p_list: "retention" })).totals.retention.count).toBe(0)
    })
})

describe("what is not known to be owed", () => {
    it("shows a finished deal with nothing ever recorded as Not recorded, not as owed", async () => {
        const client = name("Proseware")
        const old = await sorFor(client, { patch: { status: "CLOSED_WON", sales_reference: `S0${run % 100000}` } })
        const company = await companyOf(old)
        let seen = await page("dealOwner", company, { p_list: "collections" })
        expect(seen.totals.collections).toMatchObject({ count: 0, amount: null, hidden: 0, notRecorded: 1 })
        expect(seen.rows).toMatchObject([{ id: old, amount: null, notRecorded: true }])
        // Once Finance has recorded anything about it, it is owed again until ticked.
        await sql().query(
            "insert into public.commission_release_conditions (opportunity_id, condition, collected_on, ticked_by, undone_at, undone_by, undo_reason) values ($1, 'full_collection', current_date, $2, now(), $2, 'Ticked on the wrong SOR')",
            [old, ids.finance],
        )
        seen = await page("dealOwner", company, { p_list: "collections" })
        expect(seen.totals.collections).toMatchObject({ count: 1, notRecorded: 0 })
        expect(Number(seen.rows[0].amount)).toBe(125000)
    })

    it("gives the release date only to those who may see it on the SOR", async () => {
        const client = name("Litware")
        const id = await sorFor(client, { saleTypeId, flowStageId: deliveryStageId })
        const company = await companyOf(id)
        const visit = await ok(svc().from("sor_stage_visits").select("id").eq("opportunity_id", id).single(), "visit")
        const later = await one(
            svc().from("sor_stage_visits").insert({ opportunity_id: id, flow_stage_id: retentionStageId, sequence: 2, left_at: new Date().toISOString() }),
            "later visit",
        )
        await ok(
            svc().from("sor_stage_field_values").insert({ opportunity_id: id, stage_visit_id: visit.id, field_id: retentionFieldId, value: "2031-06-30" }),
            "release date",
        )
        await ok(
            svc().from("sor_stage_participants").insert({
                opportunity_id: id, employee_id: ids.stageParticipant, source: "action", opened_visit_id: later, until_rule: "stage_left",
            }),
            "participant",
        )
        const onSor = await ok((await clientFor("stageParticipant")).rpc("sor_retention", { p_opportunity_id: id }), "retention")
        expect(onSor).toBeNull()
        const seen = await page("stageParticipant", company)
        expect(JSON.stringify(seen)).not.toContain("2031-06-30")
        expect(seen.rows[0]).toMatchObject({ id, releaseDate: null, releaseHidden: true })
        expect((await page("dealOwner", company)).rows[0]).toMatchObject({ releaseDate: "2031-06-30", releaseHidden: false })
    })
})

describe("merging two records", () => {
    let loser, winner, loserSor, typedName

    beforeAll(async () => {
        typedName = name("Lakeshore")
        loserSor = await sorFor(`${typedName} Corp.`)
        loser = await companyOf(loserSor)
        winner = await companyOf(await sorFor(typedName))
    })

    it("suggests the look-alike to a Super Admin only", async () => {
        const seen = await page("superAdmin", winner)
        expect(seen.duplicates).toMatchObject([{ id: loser, sorCount: 1 }])
        expect(await page("dealOwner", winner)).not.toHaveProperty("duplicates")
    })

    it("is for a Super Admin, and not into itself", async () => {
        expect((await merge("dealOwner", loser, winner)).error?.code).toBe("42501")
        expect((await merge("superAdmin", winner, winner)).error?.message).toContain("into itself")
        expect((await (await clientFor("dealOwner")).rpc("client_company_options")).error?.code).toBe("42501")
    })

    it("moves the SORs, keeps the old address and writes on both", async () => {
        expect((await merge("superAdmin", loser, winner)).error).toBeNull()
        expect(await companyOf(loserSor)).toBe(winner)
        expect(await page("dealOwner", loser)).toEqual({ movedTo: winner })
        expect((await events(loser)).at(-1)).toMatchObject({ event: "merged_away", actor_id: ids.superAdmin })
        expect((await events(winner)).at(-1)).toMatchObject({ event: "merged_in", actor_id: ids.superAdmin })
        expect((await events(winner)).at(-1).details.sors).toEqual([loserSor])
    })

    it("refuses a record already merged, and a new SOR typed the old way lands on the winner", async () => {
        const third = await companyOf(await sorFor(name("Third")))
        expect((await merge("superAdmin", loser, third)).error?.message).toContain("already merged")
        expect((await merge("superAdmin", third, loser)).error?.message).toContain("already merged")
        expect(await companyOf(await sorFor(`${typedName} Corp.`))).toBe(winner)
        // A second merge moves the earlier pointer along too.
        expect((await merge("superAdmin", winner, third)).error).toBeNull()
        expect(await page("superAdmin", loser)).toEqual({ movedTo: third })
    })

    // A new foreign key to client_companies must be moved by client_company_merge, or be the record's own history.
    it("knows every foreign key to the record", async () => {
        const { rows } = await sql().query(`
            select c.conrelid::regclass::text || '.' || a.attname as col
              from pg_constraint c
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
             where c.contype = 'f' and c.confrelid = 'public.client_companies'::regclass
             order by 1`)
        expect(rows.map((r) => r.col.replace("public.", ""))).toEqual([
            "client_companies.merged_into", // moved: earlier pointers follow the winner
            "client_company_events.company_id", // kept: each record's own history
            "sales_opportunities.client_company_id", // moved
        ])
    })
})
