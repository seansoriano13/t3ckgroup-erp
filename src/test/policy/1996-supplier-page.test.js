/**
 * One page per supplier (#1996, spec #1994): the supplier_page_* functions, linking a typed name,
 * and the problems list #1997 reuses.
 *
 * `outsider` holds Purchasing access; `finance` Finance access; `ordinary` is a requester with neither;
 * `technical` is on the Technical Transmittal list only. IPAS status days and Transmittals are written
 * with triggers off: their own rules are tested elsewhere.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { FIXTURE_DOMAIN, ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"
import { purgeFixtureTransmittals } from "./support/transmittals.js"
import { invite, purgeAccreditations, setPurchaser } from "./support/accreditation.js"

const svc = () => serviceClient()
const SUPPLIER = 9_199_601
const SPELLING_A = "[policy-tier] Quillon Supply"
const SPELLING_B = "[policy-tier] QUILLON   supply co"
const flagged = []
const requests = []
let listRow
let poSeq = 0

const day = (offset) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * 86_400_000))

async function raw(work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const out = await work(client)
        await client.query("commit")
        return out
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}
const run = (query, values) => raw((db) => db.query(query, values))

const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const call = async (who, name, args) => {
    const { data, error } = await rpc(who, name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return data
}
const header = (who) => call(who, "supplier_page_header", { p_supplier: SUPPLIER })
const orders = (who, args = {}) => call(who, "supplier_page_orders", { p_supplier: SUPPLIER, ...args })
const offers = (who) => call(who, "supplier_page_offers", { p_supplier: SUPPLIER })
const problems = (who) => call(who, "supplier_page_problems", { p_supplier: SUPPLIER, p_limit: 100 })

async function raise({ ordered = -20, delivered = null, odooOrdered = null, supplier = SUPPLIER } = {}) {
    const po = `P9${String(199600 + (poSeq += 1)).padStart(6, "0")}`
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "import",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 1996000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "USD", origin: null, partner_ref: null, amount_total: 10, ...(odooOrdered === null ? {} : { ordered_on: day(odooOrdered) }) },
            supplier: { id: supplier, name: "[policy-tier] Quillon Supply Inc.", contact: null },
            lines: [{ line_id: 1, product_id: 1, name: "Valve", quantity: 10, unit: "pc", price_unit: 1, price_subtotal: 10, taxes: [], analytic: [], brand: null }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    for (const [step, offset] of [["ordered", ordered], ["delivered", delivered]]) {
        if (offset !== null) await run("insert into public.ipas_status_steps (ipas_id, step, reached_on) values ($1, $2, $3)", [data.id, step, day(offset)])
    }
    if (delivered !== null) await run("update public.ipas set status = 'delivered' where id = $1", [data.id])
    return data
}

const slip = (ipasId, lines, { state = "awaiting_check", submitted = 0 } = {}) =>
    raw(async (db) => {
        const { rows } = await db.query(
            `insert into public.transmittals (origin, priority, entity, check_warehouse, prepared_by, state, submitted_at)
             values ('warehouse', 'low', 'T3ck Trading', true, $1, $2, $3) returning id`,
            [ids.outsider, state, `${day(submitted)}T12:00:00+08:00`],
        )
        for (const [position, l] of lines.entries()) {
            await db.query(
                `insert into public.transmittal_lines (transmittal_id, position, kind, ipas_id, odoo_po_line_id, description, quantity, quantity_received, wh_rating, wh_remark)
                 values ($1, $2, 'po_line', $3, 1, $4, $5, $6, $7, case when $7 = 'na' then 'cracked' end)`,
                [rows[0].id, position + 1, ipasId, l.item, l.quantity, l.received ?? null, l.rating ?? null],
            )
        }
        return rows[0].id
    })

async function request(who, title) {
    const id = await call(who, "purchase_request_open", { p_title: title, p_items: [{ name: `${title} line`, quantity: 10, unit: "pc" }] })
    requests.push(id)
    const { data } = await svc().from("purchase_request_items").select("id").eq("request_id", id).single()
    return { id, itemId: data.id }
}

/** An Offer on a request from a supplier typed as `name`, with its price; `won` picks it for the line. */
async function offer(req, name, { days = null, price = 100, won = false, odooId = null, po = null } = {}) {
    const added = await call("outsider", "canvass_add_supplier", {
        p_request_id: req.id,
        p_supplier: { supplier_name: name, lead_time_days: days, odoo_supplier_id: odooId },
        p_price: {},
    })
    await call("outsider", "canvass_save_quote", { p_supplier_id: added.supplier.id, p_item_id: req.itemId, p_quote: {}, p_price: { unit_price: price } })
    if (won) await run("insert into public.request_canvass_winners (item_id, supplier_id, reason) values ($1, $2, 'cheapest')", [req.itemId, added.supplier.id])
    if (po) await run("update public.purchase_request_items set po_number = $2 where id = $1", [req.itemId, po])
    return added
}

const link = (who, name, id = SUPPLIER) => rpc(who, "supplier_name_link", { p_name: name, p_supplier: id, p_supplier_name: "[policy-tier] Quillon Supply Inc." })

let mine
let theirs
let lateIpas
let onTime
let slipId
let canvassOfA

beforeAll(async () => {
    await ensureCastLoaded()
    for (const [who, flag] of [["outsider", "has_purchasing_flow"], ["finance", "has_finance_flow"]]) {
        const { data: had } = await svc().from("employees").select(flag).eq("id", ids[who]).single()
        if (had?.[flag]) continue
        const { error } = await svc().from("employees").update({ [flag]: true }).eq("id", ids[who])
        if (error) throw error
        flagged.push([who, flag])
    }
    await setPurchaser(true)
    const { data, error } = await svc().from("ipas_signer_lists").insert({ list_key: "transmittal_technical", employee_id: ids.technical }).select("id").single()
    if (error) throw error
    listRow = data.id

    lateIpas = await raise({ ordered: -40, delivered: -10 }) // took 30, promised 20
    onTime = await raise({ ordered: -30, delivered: -25 }) // took 5
    await raise({ ordered: null, delivered: -5 }) // no order day
    await raise({ ordered: -3 }) // still open
    await raise({ ordered: -20, delivered: -15, supplier: SUPPLIER + 1 }) // somebody else

    mine = await request("ordinary", "[policy-tier] Quillon mine")
    theirs = await request("outsider", "[policy-tier] Quillon theirs")
    canvassOfA = await offer(mine, SPELLING_A, { days: 20, price: 111, won: true, po: lateIpas.po_number })
    await offer(theirs, SPELLING_B, { days: 45, price: 222 })

    slipId = await slip(lateIpas.id, [
        { item: "Valve body", quantity: 4, rating: "na" },
        { item: "Valve seal", quantity: 6, received: 5 },
        { item: "Valve stem", quantity: 2 },
    ], { submitted: -9 })
    await slip(onTime.id, [{ item: "Draft slip", quantity: 1, rating: "na" }], { state: "draft" })
})

afterAll(async () => {
    await purgeFixtureTransmittals(`%@${FIXTURE_DOMAIN}`)
    await purgeFixtureIpas(`%@${FIXTURE_DOMAIN}`)
    for (const id of requests) {
        await svc().from("request_canvasses").delete().eq("request_id", id)
        await svc().from("purchase_request_items").delete().eq("request_id", id)
        await svc().from("purchase_request_messages").delete().eq("request_id", id)
        await svc().from("purchase_request_members").delete().eq("request_id", id)
        await svc().from("purchase_requests").delete().eq("id", id)
    }
    await run("delete from public.supplier_name_links where odoo_supplier_id in ($1, $2)", [SUPPLIER, SUPPLIER + 1])
    await run("delete from public.system_audit_logs where entity_type = 'SUPPLIER' and entity_id in ($1, $2)", [String(SUPPLIER), String(SUPPLIER + 1)])
    await purgeAccreditations()
    await setPurchaser(false)
    await svc().from("ipas_signer_lists").delete().eq("id", listRow)
    for (const [who, flag] of flagged) await svc().from("employees").update({ [flag]: false }).eq("id", ids[who])
})

describe("linking a typed name", () => {
    const rowsOf = async (supplierId) =>
        (await sql().query("select supplier_name, odoo_supplier_id, updated_at from public.request_canvass_suppliers where id = $1", [supplierId])).rows[0]

    it("is for Purchasing only", async () => {
        for (const who of ["ordinary", "finance", "technical"]) {
            expect((await link(who, SPELLING_A)).error?.code, who).toBe("42501")
            expect((await rpc(who, "supplier_name_unlink", { p_name: SPELLING_A })).error?.code, who).toBe("42501")
        }
        expect((await anonymousClient().rpc("supplier_name_link", { p_name: SPELLING_A, p_supplier: SUPPLIER, p_supplier_name: "x" })).error?.code).toBe("42501")
    })

    it("refuses a name nobody typed", async () => {
        expect((await link("outsider", "[policy-tier] Nobody at all")).error?.code).toBe("22023")
    })

    it("makes two spellings read as one supplier, changes nothing on the Canvass, and says so in history", async () => {
        expect((await offers("outsider"))).toEqual([])
        const before = await rowsOf(canvassOfA.supplier.id)
        expect((await link("outsider", SPELLING_A)).error).toBeNull()
        expect((await link("outsider", "[policy-tier] quillon supply CO")).error).toBeNull()

        expect((await offers("outsider")).map((o) => o.typed_name).sort()).toEqual([SPELLING_B, SPELLING_A].sort())
        expect(await rowsOf(canvassOfA.supplier.id)).toEqual(before)
        const links = await call("outsider", "canvass_supplier_links", { p_canvass_id: canvassOfA.canvass_id })
        expect(links).toEqual([{ supplier_id: canvassOfA.supplier.id, odoo_supplier_id: SUPPLIER }])

        const head = await header("outsider")
        expect(head.name).toBe("[policy-tier] Quillon Supply Inc.")
        expect(head.linked_names.map((l) => l.typed_name)).toHaveLength(2)
        const { rows } = await sql().query("select author_id, content from public.system_audit_logs where entity_type = 'SUPPLIER' and entity_id = $1 order by created_at", [String(SUPPLIER)])
        expect(rows.map((r) => r.author_id)).toEqual([ids.outsider, ids.outsider])
        expect(rows[0].content).toBe(`Linked the typed supplier name "${SPELLING_A}" to the Odoo supplier [policy-tier] Quillon Supply Inc.`)
    })

    it("can be undone and moved, each with its own line", async () => {
        const count = async () => (await offers("outsider")).length
        await call("outsider", "supplier_name_unlink", { p_name: SPELLING_B })
        expect(await count()).toBe(1)
        expect((await link("outsider", SPELLING_B, SUPPLIER + 1)).error).toBeNull()
        expect((await link("outsider", SPELLING_B)).error).toBeNull()
        expect(await count()).toBe(2)
        const { rows } = await sql().query("select content from public.system_audit_logs where entity_type = 'SUPPLIER' and entity_id in ($1, $2)", [String(SUPPLIER), String(SUPPLIER + 1)])
        expect(rows.filter((r) => r.content.startsWith("Unlinked the typed supplier name"))).toHaveLength(1)
        expect(rows.filter((r) => r.content.startsWith("Moved the typed supplier name"))).toHaveLength(1)
    })
})

describe("orders", () => {
    it("shows the supplier's IPAS with took and promised, newest order first", async () => {
        const rows = await orders("outsider")
        expect(rows.map((r) => r.took_days)).toEqual([null, null, 5, 30])
        expect(rows.find((r) => r.ipas_id === lateIpas.id)).toMatchObject({ done: true, promised_days: 20, took_days: 30, order_day: day(-40), delivery_day: day(-10), total_count: 4 })
        expect(rows.find((r) => r.ipas_id === onTime.id)).toMatchObject({ promised_days: null, took_days: 5 })
    })

    it("pages", async () => {
        const second = await orders("outsider", { p_limit: 3, p_offset: 3 })
        expect(second.map((r) => r.ipas_id)).toEqual([lateIpas.id])
        expect(second[0].total_count).toBe(4)
    })

    it("leaves orders with a missing day out of the averages", async () => {
        expect((await header("outsider")).orders).toEqual({ total: 4, open: 1, done: 3, timed: 2, avg_took: 18, compared: 1, avg_promised: 20, avg_took_compared: 30 })
    })

    it("takes the order date from Odoo over the Ordered step", async () => {
        const ipas = await raise({ ordered: -12, delivered: -2, odooOrdered: -14 })
        expect((await orders("outsider")).find((r) => r.ipas_id === ipas.id)).toMatchObject({ order_day: day(-14), took_days: 12 })
        await run("update public.ipas set state = 'cancelled', cancel_reason = 'fixture', cancelled_at = now() where id = $1", [ipas.id])
        expect((await orders("outsider")).some((r) => r.ipas_id === ipas.id)).toBe(false)
    })

    it("is for IPAS readers only", async () => {
        expect(await orders("finance")).toHaveLength(4)
        expect(await orders("ordinary")).toEqual([])
        expect(await orders("technical")).toEqual([])
        expect((await header("ordinary")).orders).toBeNull()
    })

    it("refuses someone not signed in, and hides the inner functions", async () => {
        expect((await anonymousClient().rpc("supplier_page_orders", { p_supplier: SUPPLIER })).error?.code).toBe("42501")
        for (const [name, args] of [["_supplier_orders", {}], ["_supplier_problems", {}], ["_supplier_offers", {}], ["_supplier_canvass_rows", {}], ["_supplier_slip_problems", {}]]) {
            expect((await rpc("outsider", name, { p_supplier: SUPPLIER, ...args })).error?.code, name).toBe("42501")
        }
        expect((await (await clientFor("outsider")).from("supplier_name_links").select("*")).error?.code).toBe("42501")
    })
})

describe("offers", () => {
    it("shows Purchasing every Offer with its price and which won", async () => {
        const rows = await offers("outsider")
        expect(rows.map((r) => [r.typed_name, r.unit_price, r.won, r.price_hidden])).toEqual([
            [SPELLING_B, 222, false, false],
            [SPELLING_A, 111, true, false],
        ])
        expect((await header("outsider")).offers).toEqual({ total: 2, won: 1 })
    })

    it("shows a requester only their own request, with the price hidden", async () => {
        const rows = await offers("ordinary")
        expect(rows.map((r) => [r.request_id, r.unit_price, r.price_hidden])).toEqual([[mine.id, null, true]])
        expect((await header("ordinary")).offers).toEqual({ total: 1, won: 1 })
    })
})

describe("the set reading of requests", () => {
    it("answers as can_read_purchase_request does, for everyone", async () => {
        const gone = await request("outsider", "[policy-tier] Quillon gone")
        await run("update public.purchase_requests set deleted_at = now() where id = $1", [gone.id])
        for (const who of ["outsider", "ordinary", "finance", "superAdmin", "technical", "dealOwner", "stageParticipant"]) {
            await raw(async (db) => {
                const { rows } = await db.query("select email from public.employees where id = $1", [ids[who]])
                await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: rows[0].email, role: "authenticated" })])
                const both = await db.query(
                    `select array(select id from public.purchase_requests where id = any($1) and public.can_read_purchase_request(id) order by id) as each,
                            array(select s from public._supplier_readable_requests($1) s order by s) as sets`,
                    [requests],
                )
                expect(both.rows[0].sets, who).toEqual(both.rows[0].each)
            })
        }
    })
})

describe("problems", () => {
    it("lists damage, shortages and lateness with the record to open, not drafts", async () => {
        const rows = await problems("outsider")
        expect(rows.map((r) => [r.kind, r.record_type, r.record_id, r.item, r.quantity])).toEqual(
            expect.arrayContaining([
                ["needs_attention", "transmittal", slipId, "Valve body", 4],
                ["short", "transmittal", slipId, "Valve seal", 1],
                ["late", "ipas", lateIpas.id, lateIpas.po_number, 10],
            ]),
        )
        expect(rows).toHaveLength(3)
        expect(rows.find((r) => r.kind === "needs_attention").detail).toBe("cracked")
        expect((await header("outsider")).problems).toEqual({ needs_attention: 1, short: 1, late: 1 })
    })

    it("gives Technical what their Transmittals found, but no orders", async () => {
        expect((await problems("technical")).map((r) => r.kind).sort()).toContain("short")
    })

    it("gives someone with no access nothing, not even the name", async () => {
        expect(await header("dealOwner")).toMatchObject({ name: null, orders: null, offers: { total: 0, won: 0 }, problems: { needs_attention: 0, short: 0, late: 0 }, applications: [], linked_names: [], can_link: false })
        expect(await problems("dealOwner")).toEqual([])
    })

    it("can be asked since a day, for the Canvass warning (#1997)", async () => {
        const kindsSince = (since) =>
            raw(async (db) => {
                const { rows } = await db.query("select email from public.employees where id = $1", [ids.outsider])
                await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: rows[0].email, role: "authenticated" })])
                return (await db.query("select kind from public._supplier_problems($1, $2) order by kind", [SUPPLIER, since])).rows.map((r) => r.kind)
            })
        expect(await kindsSince(day(-9))).toEqual(["needs_attention", "short"])
        expect(await kindsSince(day(-10))).toEqual(["late", "needs_attention", "short"])
        expect(await kindsSince(day(1))).toEqual([])
    })
})

describe("accreditation", () => {
    it("shows the papers to Accreditation readers and only the status line to IPAS readers", async () => {
        await invite({ company: "[policy-tier] Quillon Supply Inc.", odooId: SUPPLIER })
        const reader = await header("stageParticipant")
        expect(reader.applications).toHaveLength(1)
        expect(reader.applications[0]).toMatchObject({ status: "draft", kind: "supplier" })
        expect(reader.applications[0].papers.length).toBeGreaterThan(0)
        expect((await header("finance")).accreditation).toMatchObject({ state: "not_accredited" })
        expect((await header("ordinary")).accreditation).toBeNull()
        expect((await header("ordinary")).applications).toEqual([])
    })
})

describe("who may open the supplier page", () => {
    const left = (value) => run("update public.employees set is_deleted = $2 where id = $1", [ids.outsider, value])

    it("gives someone who is no longer an employee no orders, offers or problems", async () => {
        for (const read of [orders, offers, problems]) expect((await read("outsider")).length).toBeGreaterThan(0)
        await left(true)
        try {
            for (const [name, read] of [["supplier_page_orders", orders], ["supplier_page_offers", offers], ["supplier_page_problems", problems]]) {
                expect(await read("outsider"), name).toEqual([])
            }
        } finally {
            await left(false)
        }
    })
})
