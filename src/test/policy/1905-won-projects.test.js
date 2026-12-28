/**
 * Every employee sees the won projects and the commission of each, and nothing else of the SOR (#1905,
 * ADR 0021 2026-12-23, ADR 0065).
 * 20270203160000_1905_won_projects.sql
 *
 * The figures are those of 1904-commission-sor-view: a CP SOR of 125,000 with a pool of 1,026.79.
 * dealOwner owns it, support supports, head is its Sales Director. technical holds Operations' one position
 * (80%, the fund has the rest). ordinary, outsider and hr have no share and cannot open it; checkByTwo is on
 * the Commission Management list and cannot open it either.
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { anonymousClient, castEmail, clientFor, ids, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { dropLiveSaleType, liveSaleTypeFields, makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, ok, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const WON = "2026-02-10"
const TITLE = "Harness order 1905"
const CLIENT = "Client of 1905"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
/** 25% of the pool for Operations, 80% of it for its one position. */
const TECHNICAL = 205.36
const OWNER = 308.04
const VALUE = 125000
const POOL = 1026.79

let restore
let stage
let position
let mine
const extra = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const view = (key, id = mine) => done(call(key, "commission_sor_view", { p_opportunity_id: id }))
const refused = async (key, id = mine) => (await call(key, "commission_sor_view", { p_opportunity_id: id })).error?.code
const list = (key, search = "1905", args = {}) => done(call(key, "commission_won_projects", { p_search: search, ...args }))
const idsIn = (data) => data.rows.map((r) => r.id)
const rowOf = async (key, id = mine) => (await list(key)).rows.find((r) => r.id === id)
const keysOf = (value) => Object.keys(value).sort()
const keysOfAll = (values) => [...new Set(values.map((v) => keysOf(v).join()))]
const same = (...keys) => [keys.sort().join()]
const objectsIn = (value) => (value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objectsIn)] : [])
/** Every number that is not a percentage, a count or a year. */
const pesosIn = (payload) =>
    objectsIn(payload).flatMap((o) => Object.entries(o).filter(([key, v]) => typeof v === "number" && !/percent|count|year|total/i.test(key)).map(([, v]) => v))

const sor = async (values = {}, registeredBy = ids.dealOwner) => {
    const id = await makeSor({ registeredBy, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, salesDirectorId: ids.head, saleTypeId: stage.sale_type_id, flowStageId: stage.flow_stage_id })
    extra.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date: WON, project_title: TITLE, client_name: CLIENT, ...values }).eq("id", id), "sor")
    return id
}
const setHolders = (holders) =>
    done(call("superAdmin", "commission_set_position_holders", { p_position_id: position, p_holders: holders, p_opportunity_id: null }))
const holder = (key, startsOn = null, endsOn = null) => ({ employeeId: ids[key], percent: null, startsOn, endsOn })
const tick = (id, condition, collectedOn = null) =>
    done(call("superAdmin", "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: collectedOn }))
const clearReleases = async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    stage = await liveSaleTypeFields()
    await sql().query("delete from public.commission_position_holders")
    await clearReleases()
    const { id: operations } = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "operations")
    const { data: made } = await svc().from("commission_positions").insert([
        { department_id: operations, name: "Packer", allocation_percent: 80 },
        { department_id: operations, name: "Department Reserve Fund", allocation_percent: 20 },
    ]).select("id, name")
    position = made.find((p) => p.name === "Packer").id
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
    mine = await sor()
    extra.length = 0
})
beforeEach(async () => {
    await clearReleases()
    await setHolders([holder("technical")])
    if (extra.length) await svc().from("sales_opportunities").delete().in("id", extra.splice(0))
})
afterAll(async () => {
    await clearReleases()
    await svc().from("sales_opportunities").delete().in("id", [mine, ...extra])
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await sql().query("delete from public.commission_position_holders")
    await dropLiveSaleType()
    await restore()
    await sql().query("delete from public.commission_change_log")
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("the window of someone who cannot open the SOR", () => {
    it("carries exactly the commission view, and not one amount with no share", async () => {
        await tick(mine, "full_collection", "2026-03-05")
        await tick(mine, "hr_clearance")
        await done(call("hr", "commission_undo_condition", { p_opportunity_id: mine, p_condition: "hr_clearance", p_reason: "A private note" }))
        for (const key of ["ordinary", "outsider"]) {
            expect(await done(call(key, "sor_access_level", { p_opportunity_id: mine }))).toBe("none")
            const data = await view(key)
            expect(keysOf(data)).toEqual(["collectedOn", "conditions", "contractDate", "fixed", "mine", "opportunityId", "schedule", "settled", "sor", "split"])
            expect(data).toMatchObject({ contractDate: WON, collectedOn: "2026-03-05", mine: null })
            expect(data.sor).toEqual({ sorNo: expect.stringMatching(/./), projectTitle: TITLE, clientName: CLIENT, stage: "[policy-tier] Enquiry" })
            expect(keysOf(data.schedule)).toEqual(["cycleEnd", "cycleStart", "lateFor", "onRelease", "paidOutside", "release", "waiting"])

            expect(keysOf(data.split)).toEqual([
                "canOverride", "clientName", "contractDate", "departmentShares", "fullView", "id", "opportunityId", "projectTitle", "projectType",
                "rateAsOfDate", "rates", "salesRoleShares", "sorCode", "unattributedSalesPercent", "usesOwnDepartments", "usesOwnHolders",
            ])
            expect(keysOfAll(data.split.salesRoleShares)).toEqual(same("employee", "percent", "role"))
            const [sales, others] = [data.split.departmentShares.filter((d) => d.isSales), data.split.departmentShares.filter((d) => !d.isSales)]
            expect(keysOfAll(sales)).toEqual(same("allocationPercent", "isSales", "key", "name"))
            expect(keysOfAll(others)).toEqual(same("allocationPercent", "isSales", "key", "name", "positions"))
            const positions = others.flatMap((d) => d.positions)
            expect(keysOfAll(positions)).toEqual(same("allocationPercent", "holders", "id", "isFund", "name", "ownSet", "unattributedPercent"))
            expect(keysOfAll(positions.flatMap((p) => p.holders))).toEqual(same("employee", "percent"))
            // Names with percentages, as the policy publishes them.
            expect(data.split.salesRoleShares.map((s) => [s.employee.id, s.percent])).toEqual([[ids.dealOwner, 60], [ids.support, 25], [ids.head, 15]])

            expect(keysOf(data.conditions)).toEqual(["conditions", "eligible", "missing", "opportunityId", "ready"])
            expect(keysOfAll(data.conditions.conditions)).toEqual(same("at", "by", "canTick", "canUndo", "collectedOn", "done", "history", "key"))
            expect(data.conditions.conditions.some((c) => c.canTick)).toBe(false)
            expect(keysOfAll(data.conditions.conditions.flatMap((c) => c.history))).toEqual(same("at", "by", "collectedOn", "undoneAt", "undoneBy"))
            expect(pesosIn(data)).toEqual([])
            expect(JSON.stringify(data)).not.toMatch(/private note|"amount"|contractValue|commissionPool|commissionableRevenue|expected/)
        }
    })

    it("sends nothing more through the breakdown on its own; who can open the SOR gets what they did", async () => {
        const deal = ["createdAt", "flowStageId", "hasMissingParticipants", "opportunityNo", "participants", "saleTypeId", "status"]
        const breakdown = async (key) => keysOf(await done(call(key, "commission_sor_breakdown", { p_opportunity_id: mine }))).filter((k) => deal.includes(k))
        expect(await breakdown("ordinary")).toEqual([])
        expect(await breakdown("technical")).toEqual([])
        expect(await breakdown("dealOwner")).toEqual(deal)
        expect(await breakdown("checkByTwo")).toEqual(deal)
    })

    it("gives each their own level: a share holder their amount, Commission Management everything", async () => {
        const technical = await view("technical")
        expect(technical.mine).toEqual({ amount: TECHNICAL, paid: TECHNICAL, cuts: [] })
        expect(technical.split).not.toHaveProperty("contractValue")
        expect(await done(call("checkByTwo", "sor_access_level", { p_opportunity_id: mine }))).toBe("none")
        expect((await view("checkByTwo")).split).toMatchObject({ contractValue: VALUE, commissionPool: expect.closeTo(POOL, 2) })
    })

    it("stays closed without a Contract Date, but for someone with a share; a lost, deleted, practice or Retail one too", async () => {
        const closed = {
            open: await sor({ contract_date: null }),
            lost: await sor({ status: "CLOSED_LOST", lost_reason: "Price", sales_reference: "S01905", sale_type_id: null, flow_stage_id: null }),
            deleted: await sor({ is_deleted: true }),
            practice: await sor({ is_scratch: true }),
            retail: await sor({ is_retail: true }),
        }
        for (const [what, id] of Object.entries(closed)) {
            for (const key of ["ordinary", "outsider", "hr"]) {
                expect(await refused(key, id), `${what} for ${key}`).toBe("42501")
                expect((await call(key, "commission_sor_breakdown", { p_opportunity_id: id })).error?.code, `${what} for ${key}`).toBe("42501")
            }
        }
        // Worked out at today's rate, twice the one of WON.
        expect((await view("technical", closed.open)).mine).toMatchObject({ amount: 410.71 })
        expect((await view("dealOwner", closed.open)).mine).toMatchObject({ amount: 616.07 })
        // The day it gets one, it opens.
        await ok(svc().from("sales_opportunities").update({ contract_date: WON }).eq("id", closed.open), "won")
        expect((await view("ordinary", closed.open)).mine).toBeNull()

        for (const key of ["ordinary", "technical", "dealOwner", "superAdmin"]) {
            const shown = idsIn(await list(key))
            expect(shown.sort(), key).toEqual([mine, closed.open].sort())
        }
        await ok(svc().from("sales_opportunities").update({ contract_date: null }).eq("id", closed.open), "undone")
        for (const key of ["ordinary", "technical", "superAdmin"]) expect(idsIn(await list(key)), key).toEqual([mine])
    })

    it("is refused to a deleted employee and someone signed out", async () => {
        expect(await refused("deleted")).toBe("42501")
        expect((await call("deleted", "commission_won_projects")).error?.code).toBe("42501")
        expect((await anonymousClient().rpc("commission_won_projects")).error?.code).toBe("42501")
        const { rows } = await sql().query(
            `select p.proname from pg_proc p, unnest(array['anon', 'authenticated']) r
              where p.pronamespace = 'public'::regnamespace and p.proname in ('_commission_may_see_sor', '_commission_stage_label') and has_function_privilege(r, p.oid, 'execute')`)
        expect(rows).toEqual([])
    })
})

describe("the list", () => {
    const ROW = ["clientName", "collectedOn", "contractDate", "id", "mine", "projectTitle", "schedule", "sorNo", "stage", "unrated"]

    it("gives everyone the same projects, each with their own amount or none", async () => {
        await tick(mine, "full_collection", "2026-03-05")
        for (const [key, amount] of [["ordinary", null], ["hr", null], ["technical", TECHNICAL], ["dealOwner", OWNER], ["head", 77.01]]) {
            const data = await list(key)
            expect(keysOf(data), key).toEqual(["fullView", "rows", "total"])
            expect(data, key).toMatchObject({ fullView: false, total: 1 })
            expect(keysOf(data.rows[0]), key).toEqual(ROW)
            expect(data.rows[0], key).toMatchObject({
                id: mine, projectTitle: TITLE, clientName: CLIENT, stage: "[policy-tier] Enquiry", contractDate: WON, collectedOn: "2026-03-05", unrated: false,
                schedule: { onRelease: false, waiting: ["conditions"] },
                mine: amount === null ? null : { amount, paid: amount },
            })
            expect(pesosIn(data), key).toEqual(amount === null ? [] : [amount, amount])
        }
    })

    it("has the contract value and the pool for the full view only", async () => {
        for (const key of ["superAdmin", "finance", "checkByTwo"]) {
            const data = await list(key)
            expect(data.fullView, key).toBe(true)
            expect(keysOf(data.rows[0]), key).toEqual([...ROW, "commissionPool", "contractValue"].sort())
            expect(data.rows[0], key).toMatchObject({ contractValue: VALUE, commissionPool: expect.closeTo(POOL, 2), mine: null })
        }
    })

    it("says what the window says about the amount, the release and the dates", async () => {
        const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        for (const condition of TICKS) await tick(mine, condition, condition === "full_collection" ? "2026-03-05" : null)
        const { id: lineId } = await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).eq("opportunity_id", mine).single(), "line")
        await done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids.technical, p_percent: 50, p_reason: "Late" }))
        // A cut Management typed on a Draft can still change: not shown yet.
        expect((await rowOf("technical")).mine).toEqual({ amount: TECHNICAL, paid: TECHNICAL })
        await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))
        await approveWholeRelease(releaseId)

        for (const key of ["ordinary", "technical", "dealOwner", "checkByTwo"]) {
            const [row, window] = [await rowOf(key), await view(key)]
            expect(row.schedule, key).toEqual(window.schedule)
            expect(row.schedule, key).toMatchObject({ onRelease: true, release: { kind: "may", year: 2026, status: "approved" } })
            expect(row, key).toMatchObject({ contractDate: window.contractDate, collectedOn: window.collectedOn })
            expect(row.mine, key).toEqual(window.mine && { amount: window.mine.amount, paid: window.mine.paid })
        }
        expect((await rowOf("technical")).mine).toEqual({ amount: TECHNICAL, paid: 102.68 })
        expect(JSON.stringify(await list("dealOwner"))).not.toMatch(/Late|cuts/)
    })

    it("follows each date limit: the holder's last day, the Collection Cut-off and the first day of a rate", async () => {
        await setHolders([holder("technical", null, WON), holder("outsider", "2026-02-11")])
        const after = await sor({ contract_date: "2026-02-11" })
        for (const [id, holds, not] of [[mine, "technical", "outsider"], [after, "outsider", "technical"]]) {
            expect((await rowOf(holds, id)).mine).toEqual({ amount: TECHNICAL, paid: TECHNICAL })
            expect((await rowOf(not, id)).mine).toBeNull()
        }

        await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        await tick(mine, "full_collection", "2026-04-30")
        await tick(after, "full_collection", "2026-05-01")
        expect((await rowOf("ordinary")).schedule).toMatchObject({ release: { kind: "may", year: 2026 }, lateFor: null })
        expect((await rowOf("ordinary", after)).schedule).toMatchObject({ release: { kind: "catch_up" }, lateFor: { collectionCutoff: "2026-04-30" } })

        const [none, first] = [await sor({ contract_date: "2019-12-31" }), await sor({ contract_date: "2020-01-01" })]
        expect(await rowOf("dealOwner", none)).toMatchObject({ unrated: true, mine: null })
        expect(await rowOf("dealOwner", first)).toMatchObject({ unrated: false, mine: { amount: OWNER } })
        expect(await rowOf("checkByTwo", none)).toMatchObject({ unrated: true, contractValue: null, commissionPool: null })
    })

    it("names the Stage from the Sales Flow version the SOR runs, or its status where it runs none", async () => {
        const legacy = await sor({ sale_type_id: null, flow_stage_id: null })
        const { label } = await ok(svc().from("crm_pipeline_stages").select("label").eq("code", "LEAD").single(), "label")
        expect((await rowOf("ordinary", legacy)).stage).toBe(label)
        // With no version on record it is the live flow's; with one, the name the version had.
        expect((await rowOf("ordinary")).stage).toBe("[policy-tier] Enquiry")
        const { flow_id: flowId } = await ok(svc().from("flow_stages").select("flow_id").eq("id", stage.flow_stage_id).single(), "flow")
        const { id: version } = await ok(svc().from("flow_snapshots").insert({ flow_id: flowId, version: 1905, snapshot_data: { stages: [{ id: stage.flow_stage_id, name: "Its name then" }] } }).select("id").single(), "version")
        const versioned = await sor({ flow_snapshot_id: version })
        expect((await rowOf("ordinary", versioned)).stage).toBe("Its name then")
        await svc().from("sales_opportunities").delete().eq("id", versioned)
        await svc().from("flow_snapshots").delete().eq("id", version)
    })

    it("comes a page at a time, newest PO date first, and searches only what it shows", async () => {
        const days = ["2026-02-12", "2026-02-13", "2026-02-09"]
        const [b, c, last] = [await sor({ contract_date: days[0] }), await sor({ contract_date: days[1] }), await sor({ contract_date: days[2], client_name: "Hundred% Gear 1905" })]
        const all = [c, b, mine, last]
        expect(idsIn(await list("ordinary"))).toEqual(all)
        for (const [page, expected] of [[1, all.slice(0, 3)], [2, all.slice(3)], [3, []], [0, all.slice(0, 3)]]) {
            const data = await list("ordinary", "1905", { p_page: page, p_page_size: 3 })
            expect(idsIn(data), `page ${page}`).toEqual(expected)
            expect(data.total).toBe(4)
        }
        expect((await list("ordinary", "1905", { p_page_size: 0 })).rows).toHaveLength(1)

        const { sorNo } = await rowOf("ordinary", last)
        expect(idsIn(await list("ordinary", ` ${sorNo.toLowerCase()} `))).toContain(last)
        expect(idsIn(await list("ordinary", "hundred% gear"))).toEqual([last])
        expect(idsIn(await list("ordinary", "HARNESS ORDER 1905"))).toHaveLength(4)
        // Neither a wildcard, nor anything the list does not show.
        for (const search of ["1905%gear", "order_1905", "REFERRAL", "125000", "Deal Owner"]) expect((await list("ordinary", search)).total, search).toBe(0)
    })
})

describe("the SOR itself", () => {
    /** Everything a signed-in person can read of any SOR straight from the tables, and what the SOR's own readers say. */
    const directReads = async (client, tables, key) => {
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: castEmail(key), sub: ids[key], role: "authenticated" })])
        await client.query("set local role authenticated")
        const read = {}
        const ask = async (name, text, values = []) => {
            await client.query("savepoint ask")
            try {
                read[name] = (await client.query(text, values)).rows
            } catch (error) {
                read[name] = error.code
                await client.query("rollback to savepoint ask")
            }
        }
        for (const table of tables) await ask(table, `select to_jsonb(t) as row from public.${table} t order by 1`)
        for (const fn of ["sor_access_level", "sor_locked_summary", "sor_participant_record", "sor_participant_items", "sor_visible_visit_ids", "sor_access_contact", "sor_can_edit_opportunity", "commission_sor_conditions"]) {
            await ask(fn, `select to_jsonb(x) as row from public.${fn}($1) x order by 1`, [mine])
        }
        await ask("window", "select public.commission_sor_view($1) is not null as row", [mine])
        await client.query("reset role")
        return read
    }

    it("gives everyone the same rows as before, and nothing to someone without access", async () => {
        await ok(svc().from("sales_opportunity_logs").insert({ opportunity_id: mine, author_id: ids.dealOwner, type: "COMMENT", content: "Not for everyone" }), "note")
        await ok(svc().from("sales_opportunity_items").insert({ opportunity_id: mine, product_name: "Harness", quantity: 1, unit_price: 10 }), "item")
        const { rows } = await sql().query(
            `select distinct c.table_name from information_schema.columns c
               join information_schema.tables t using (table_schema, table_name)
              where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.column_name = 'opportunity_id' order by 1`)
        const tables = ["sales_opportunities", ...rows.map((r) => r.table_name)]
        expect(tables.length).toBeGreaterThan(15)
        const people = ["ordinary", "outsider", "technical", "hr", "finance", "checkByTwo", "dealOwner", "support", "head", "superAdmin", "deleted"]
        const migration = (name) => readFileSync(`supabase/migrations/${name}.sql`, "utf8")

        const client = await sql().connect()
        try {
            await client.query("begin")
            const readAll = async () => {
                const all = {}
                for (const key of people) all[key] = await directReads(client, tables, key)
                return all
            }
            // As it was when these ran: #1912 gave the table more columns, which the older function does not know.
            await client.query("alter table public.commission_release_conditions drop column amount, drop column note, drop column percent")
            await client.query(migration("20270203150000_1904_commission_sor_view"))
            const before = await readAll()
            await client.query(migration("20270203160000_1905_won_projects"))
            const after = await readAll()

            for (const key of people) {
                const { window: windowBefore, ...rowsBefore } = before[key]
                const { window: windowAfter, ...rowsAfter } = after[key]
                expect(rowsAfter, key).toEqual(rowsBefore)
                const opened = ["ordinary", "outsider", "hr"].includes(key)
                expect(windowBefore, key).toEqual(opened || key === "deleted" ? "42501" : [{ row: true }])
                expect(windowAfter, key).toEqual(key === "deleted" ? "42501" : [{ row: true }])
            }
            // The reads do see something, and nothing at all of this SOR for someone without access.
            expect(JSON.stringify(after.dealOwner.sales_opportunity_logs)).toContain("Not for everyone")
            for (const key of ["ordinary", "outsider", "technical", "checkByTwo"]) {
                for (const table of tables) expect(JSON.stringify(after[key][table]), `${key} ${table}`).not.toContain(mine)
                expect(after[key].sor_access_level, key).toEqual([{ row: "none" }])
                for (const fn of ["sor_locked_summary", "sor_participant_record", "sor_participant_items", "sor_visible_visit_ids"]) expect(after[key][fn], `${key} ${fn}`).toEqual([])
            }
        } finally {
            await client.query("rollback").catch(() => {})
            client.release()
        }
    })
})
