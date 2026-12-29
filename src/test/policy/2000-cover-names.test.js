/**
 * Covered supplier names on a Canvass (#2000, spec #1994): while covered, no path a client can read
 * gives a supplier's name, Odoo id, link or file to anyone but the person who added it.
 * 20270206190000_2000_cover_supplier_names.sql
 *
 *   outsider     Purchasing, on the request: adds two suppliers (the typist)
 *   stageParticipant  Purchasing: adds the third, so types one and not the others
 *   dealOwner    Deal Team, a member of the request: reads (the approver's view)
 *   superAdmin   typed nothing
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"

const svc = () => serviceClient()
const requestIds = []
const ok = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const as = async (who) => clientFor(who)

const NAMES = ["Zorvane Trading", "Quillmar Supply", "Vextrel Depot"]
const LINK = (n) => `https://example.test/hidden-link-${n}`
const FILES = (n) => [{ url: `https://example.test/hidden-file-${n}.pdf`, name: `hidden-quotation-${n}.pdf` }]
const SHEET = [{ url: "https://example.test/hidden-sheet.xlsx", name: "hidden-sheet.xlsx" }]
const ODOO = 990200
const VIEWERS = ["outsider", "stageParticipant", "dealOwner", "superAdmin"]

/** Words that give a supplier away: its name, Odoo id, link and file. */
const secretsOf = (n) => [NAMES[n], String(ODOO + n), `hidden-link-${n}`, `hidden-file-${n}`, `hidden-quotation-${n}`]
const ALL = [0, 1, 2].flatMap(secretsOf).concat("hidden-sheet")
/** What each viewer typed, so may still be told by canvass_covered_own. */
const TYPED = { outsider: [0, 1], stageParticipant: [2], dealOwner: [], superAdmin: [] }

async function canvassed(title, lines = 2) {
    const id = await ok(
        (await as("outsider")).rpc("purchase_request_open", {
            p_title: `${MARKER} ${title}`,
            p_items: Array.from({ length: lines }, (_, i) => ({ name: `${MARKER} ${title} line ${i + 1}`, quantity: 1, unit: "pc" })),
        }),
        "open",
    )
    requestIds.push(id)
    for (const [who, side] of [["dealOwner", "sales"], ["stageParticipant", "purchasing"]]) {
        await ok(svc().from("purchase_request_members").upsert({ request_id: id, employee_id: ids[who], side }, { onConflict: "request_id,employee_id" }), "member")
    }
    const items = (await ok(svc().from("purchase_request_items").select("id, name").eq("request_id", id).order("name"), "items")).map((i) => i.id)
    const suppliers = []
    let canvass
    for (const n of [0, 1, 2]) {
        const who = n === 2 ? "stageParticipant" : "outsider"
        const added = await ok(
            (await as(who)).rpc("canvass_add_supplier", {
                p_request_id: id,
                p_supplier: { supplier_name: NAMES[n], odoo_supplier_id: ODOO + n, lead_time_days: 3 + n },
                p_price: {},
            }),
            "supplier",
        )
        canvass = added.canvass_id
        suppliers.push(added.supplier.id)
        for (const item of items) {
            await save(who, added.supplier.id, item, { source_link: LINK(n), brochure: FILES(n), brand: `Brand ${n}` }, 100 + n)
        }
    }
    await ok((await as("outsider")).from("request_canvasses").update({ attachments: SHEET }).eq("id", canvass).select(), "sheet")
    return { id, items, suppliers, canvass }
}

async function save(who, supplier, item, quote, price) {
    return ok(
        (await as(who)).rpc("canvass_save_quote", { p_supplier_id: supplier, p_item_id: item, p_quote: quote, p_price: price ? { unit_price: price } : {} }),
        "quote",
    )
}
const cover = async (canvass, on, who = "outsider") => (await as(who)).rpc("canvass_set_cover", { p_canvass_id: canvass, p_covered: on })
const pick = async (item, supplier, reason = "Cheapest", who = "outsider") =>
    (await as(who)).from("request_canvass_winners").upsert({ item_id: item, supplier_id: supplier, reason }, { onConflict: "item_id" }).select()
const stateOf = (canvass) => ok(svc().from("request_canvasses").select("covered, names_revealed_at, attachments").eq("id", canvass).single(), "state")
const realNames = async (canvass) =>
    (await ok(svc().from("request_canvass_suppliers").select("supplier_name").eq("canvass_id", canvass), "names")).map((s) => s.supplier_name).sort()
const lines = async (request) =>
    (await ok(svc().from("purchase_request_messages").select("content").eq("request_id", request).order("created_at"), "lines")).map((l) => l.content)

/** Everything a signed-in client can read about this Canvass, path by path. */
async function everything(who, req) {
    const c = await as(who)
    const q = (table) => c.from(table).select("*")
    const reads = {
        canvass: q("request_canvasses").eq("id", req.canvass),
        suppliers: q("request_canvass_suppliers").eq("canvass_id", req.canvass),
        quotes: q("request_canvass_quotes").eq("canvass_id", req.canvass),
        prices: c.from("request_canvass_quote_prices").select("*, request_canvass_quotes!inner(*, request_canvass_suppliers!request_canvass_quotes_supplier_id_canvass_id_fkey(*))").eq("request_canvass_quotes.canvass_id", req.canvass),
        winners: c.from("request_canvass_winners").select("*").in("item_id", req.items),
        backups: c.from("request_canvass_backups").select("*").in("item_id", req.items),
        embed: c.from("request_canvasses").select("*, request_canvass_suppliers(*)").eq("id", req.canvass),
        messages: c.from("purchase_request_messages").select("*").eq("request_id", req.id),
        notifications: c.from("notifications").select("*").eq("reference_id", req.id),
        audit: c.from("system_audit_logs").select("*").eq("entity_type", "SUPPLIER"),
        list: c.rpc("canvass_list").eq("id", req.canvass),
        links: c.rpc("canvass_supplier_links", { p_canvass_id: req.canvass }),
        history: c.rpc("canvass_supplier_history", { p_canvass_id: req.canvass }),
        projection: c.rpc("canvass_offer_projection", { p_canvass_id: req.canvass }),
    }
    for (const n of [0, 1, 2]) {
        reads[`supplierPage${n}`] = c.rpc("supplier_page_header", { p_supplier: ODOO + n })
        reads[`supplierOffers${n}`] = c.rpc("supplier_page_offers", { p_supplier: ODOO + n })
        reads[`supplierOrders${n}`] = c.rpc("supplier_page_orders", { p_supplier: ODOO + n })
        reads[`supplierProblems${n}`] = c.rpc("supplier_page_problems", { p_supplier: ODOO + n })
    }
    const out = {}
    for (const [name, query] of Object.entries(reads)) {
        const { data, error } = await query
        // A refused path gives nothing; a mistyped one would hide a leak, so the embeds must work.
        if (error && ["winners", "backups", "embed", "suppliers", "quotes", "messages", "list"].includes(name)) throw new Error(`${name}: ${error.message}`)
        // The supplier page echoes the id it was asked for.
        out[name] = JSON.stringify(data ?? null)
    }
    return out
}

async function leaks(who, req, secrets = ALL) {
    const out = await everything(who, req)
    return Object.entries(out).flatMap(([path, text]) => secrets.filter((s) => text.includes(s)).map((s) => `${path}: ${s}`))
}

beforeAll(async () => {
    await ensureCastLoaded()
    await ok(svc().from("employees").update({ has_purchasing_flow: true }).in("id", [ids.outsider, ids.stageParticipant]), "purchasing flag")
})

afterAll(async () => {
    for (const id of requestIds) {
        await svc().from("request_canvasses").delete().eq("request_id", id)
        await svc().from("purchase_requests").delete().eq("id", id)
    }
    await svc().from("employees").update({ has_purchasing_flow: false }).in("id", [ids.outsider, ids.stageParticipant])
})

describe("before, during and after", () => {
    let req

    beforeAll(async () => {
        req = await canvassed("Covering")
    })

    it("reads the names before covering", async () => {
        for (const who of VIEWERS) {
            const found = await leaks(who, req)
            expect(found, who).toEqual(expect.arrayContaining([`suppliers: ${NAMES[0]}`, "quotes: hidden-link-0", "canvass: hidden-sheet"]))
        }
    })

    it("lets only Purchasing cover", async () => {
        expect((await cover(req.canvass, true, "dealOwner")).error.message).toMatch(/Only Purchasing/)
        const direct = await (await as("outsider")).from("request_canvasses").update({ covered: true }).eq("id", req.canvass).select()
        expect(direct.error.code).toBe("42501")
    })

    it("sends no name, Odoo id, link or file to anyone while covered, by any path", async () => {
        await ok(cover(req.canvass, true), "cover")
        for (const who of VIEWERS) expect(await leaks(who, req), who).toEqual([])
    })

    it("says nothing of a covered supplier's past or accreditation, to the typist too", async () => {
        for (const who of VIEWERS) {
            for (const fn of ["canvass_supplier_history", "canvass_supplier_accreditation", "canvass_supplier_links"]) {
                expect(await ok((await as(who)).rpc(fn, { p_canvass_id: req.canvass }), fn), `${who} ${fn}`).toEqual([])
            }
        }
    })

    it("shows each supplier as a letter, in letter order, and says so in the history", async () => {
        const rows = await ok((await as("dealOwner")).from("request_canvass_suppliers").select("supplier_name, sort_order").eq("canvass_id", req.canvass).order("sort_order"), "rows")
        expect(rows).toEqual([1, 2, 3].map((n) => ({ supplier_name: `Supplier ${"ABC"[n - 1]}`, sort_order: n })))
        const history = await lines(req.id)
        expect(history.at(-1)).toMatch(/supplier names covered/)
        expect(history.filter((l) => /lead time of Supplier [ABC] is/.test(l))).toHaveLength(3)
    })

    it("tells each person only what they typed, Super Admins included", async () => {
        for (const who of VIEWERS) {
            const own = JSON.stringify(await ok((await as(who)).rpc("canvass_covered_own", { p_canvass_id: req.canvass }), "own"))
            const mine = TYPED[who]
            for (const n of [0, 1, 2]) {
                for (const secret of secretsOf(n)) expect(own.includes(secret), `${who} ${secret}`).toBe(mine.includes(n))
            }
            expect(own).not.toContain("hidden-sheet")
        }
    })

    it("keeps the real values in tables nobody can select", async () => {
        for (const who of VIEWERS) {
            for (const table of ["request_canvass_covered_suppliers", "request_canvass_covered_offers", "request_canvass_covered_files", "request_canvass_covered_lines"]) {
                expect((await (await as(who)).from(table).select("*")).error?.code, `${who} ${table}`).toBe("42501")
            }
        }
    })

    it("refuses someone else changing who a supplier is, or its link and files", async () => {
        const other = await as("stageParticipant")
        const rename = await other.from("request_canvass_suppliers").update({ supplier_name: "Guess" }).eq("id", req.suppliers[0]).select()
        expect(rename.error.message).toMatch(/Only the person who added/)
        const link = await other.rpc("canvass_save_quote", { p_supplier_id: req.suppliers[0], p_item_id: req.items[0], p_quote: { source_link: "https://example.test/x" }, p_price: {} })
        expect(link.error.message).toMatch(/Only the person who added/)
        const sheet = await other.from("request_canvasses").update({ attachments: SHEET }).eq("id", req.canvass).select()
        expect(sheet.error.message).toMatch(/closed/)
        const linkName = await other.rpc("supplier_name_link", { p_name: "Supplier A", p_supplier: ODOO, p_supplier_name: "Anyone" })
        expect(linkName.error).not.toBeNull()
    })

    it("keeps prices, lead time, brand and other details editable by everyone in Purchasing", async () => {
        await save("stageParticipant", req.suppliers[0], req.items[0], { remarks: "Folding" }, 250)
        const same = await (await as("stageParticipant")).from("request_canvass_suppliers").update({ supplier_name: (await ok(svc().from("request_canvass_suppliers").select("supplier_name").eq("id", req.suppliers[0]).single(), "n")).supplier_name, odoo_supplier_id: null, lead_time_days: 9 }).eq("id", req.suppliers[0]).select()
        expect(same.error).toBeNull()
        expect((await lines(req.id)).at(-1)).toMatch(/lead time of Supplier [ABC] changed from 3 days to 9 days/)
        for (const who of VIEWERS) expect(await leaks(who, req), who).toEqual([])
    })

    it("lets the typist change and clear their own link and files, still unseen by others", async () => {
        await save("outsider", req.suppliers[1], req.items[1], { source_link: null, brochure: [] })
        const own = await ok((await as("outsider")).rpc("canvass_covered_own", { p_canvass_id: req.canvass }), "own")
        const cleared = own.offers.filter((o) => !o.source_link && o.brochure.length === 0)
        expect(cleared).toHaveLength(1)
        await save("outsider", req.suppliers[1], req.items[1], { source_link: LINK(1), brochure: FILES(1) })
        for (const who of VIEWERS) expect(await leaks(who, req), who).toEqual([])
    })

    it("letters a supplier added while covered, and names nobody in its history", async () => {
        const added = await ok(
            (await as("stageParticipant")).rpc("canvass_add_supplier", { p_request_id: req.id, p_supplier: { supplier_name: "Brixlow Works", lead_time_days: 2 }, p_price: {} }),
            "add",
        )
        expect(added.supplier.supplier_name).toBe("Supplier D")
        expect((await lines(req.id)).join("\n")).not.toContain("Brixlow")
        expect(await leaks("dealOwner", req, ["Brixlow"])).toEqual([])
        await ok((await as("stageParticipant")).from("request_canvass_suppliers").delete().eq("id", added.supplier.id), "remove")
    })

    it("says letters in the backup's history, and stays covered while a line has no winner", async () => {
        await ok(pick(req.items[0], req.suppliers[0], "Fastest"), "pick")
        await ok((await as("outsider")).from("request_canvass_backups").insert({ item_id: req.items[0], supplier_id: req.suppliers[1], reason: "Slower" }), "backup")
        expect((await lines(req.id)).at(-1)).toMatch(/Supplier [ABC] marked as backup/)
        expect((await stateOf(req.canvass)).covered).toBe(true)
        for (const who of VIEWERS) expect(await leaks(who, req), who).toEqual([])
    })

    it("shows everything once every line has a winner, with a history line saying which was who", async () => {
        await ok(pick(req.items[1], req.suppliers[2], "Fastest"), "pick")
        const state = await stateOf(req.canvass)
        expect(state.covered).toBe(false)
        expect(state.names_revealed_at).not.toBeNull()
        expect(state.attachments).toEqual(SHEET)
        expect(await realNames(req.canvass)).toEqual([...NAMES].sort())
        for (const who of VIEWERS) {
            expect(await leaks(who, req), who).toEqual(expect.arrayContaining([`suppliers: ${NAMES[0]}`, "quotes: hidden-link-0", "quotes: hidden-file-2"]))
        }
        const history = await lines(req.id)
        expect(history.at(-1)).toMatch(/every line has a winner.*Supplier A is /)
        expect(history.join("\n")).toContain(`lead time of ${NAMES[0]} is 3 days`)
    })

    it("cannot be covered again, and asks a new reason to change a winner", async () => {
        expect((await cover(req.canvass, true)).error.message).toMatch(/before the first winner/)
        const same = await pick(req.items[0], req.suppliers[1], " fastest ")
        expect(same.error.message).toMatch(/new reason/)
        await ok(pick(req.items[0], req.suppliers[1], "First one cannot deliver"), "change")
        expect((await lines(req.id)).join("\n")).toMatch(new RegExp(`winner changed from ${NAMES[0]} to ${NAMES[1]}. First one cannot deliver`))
    })

    it("asks it too when the winner is cleared and picked again, or changed for every line", async () => {
        await ok((await as("outsider")).from("request_canvass_winners").delete().eq("item_id", req.items[0]), "clear")
        expect((await pick(req.items[0], req.suppliers[0], "First one cannot deliver")).error.message).toMatch(/new reason/)
        const all = await (await as("outsider")).rpc("canvass_pick_supplier_for_all", { p_canvass_id: req.canvass, p_supplier_id: req.suppliers[0], p_reason: "Fastest" })
        expect(all.error.message).toMatch(/new reason/)
        await ok(pick(req.items[0], req.suppliers[0], "Back in stock"), "again")
    })
})

describe("who may not read the Canvass", () => {
    it("gets no supplier links, before or after names are shown", async () => {
        const req = await canvassed("Links")
        const links = async (who) => ok((await as(who)).rpc("canvass_supplier_links", { p_canvass_id: req.canvass }), "links")
        expect(await links("dealOwner")).toHaveLength(3)
        expect(await links("ordinary")).toEqual([])
        const left = (value) => ok(svc().from("employees").update({ is_deleted: value }).eq("id", ids.dealOwner), "left")
        await left(true)
        try {
            expect(await links("dealOwner")).toEqual([])
        } finally {
            await left(false)
        }
    })
})

describe("turned off early", () => {
    let req

    beforeAll(async () => {
        // The supplier page gathers every Canvass of a supplier, so the shown ones above go first.
        for (const id of requestIds) await ok(svc().from("request_canvasses").delete().eq("request_id", id), "earlier")
        req = await canvassed("Early")
        await ok(cover(req.canvass, true), "cover")
    })

    it("lets a Super Admin turn it off, and the history says who", async () => {
        await ok(cover(req.canvass, false, "superAdmin"), "off")
        const last = await ok(svc().from("purchase_request_messages").select("content, author_id").eq("request_id", req.id).order("created_at", { ascending: false }).limit(1).single(), "last")
        expect(last.author_id).toBe(ids.superAdmin)
        expect(last.content).toMatch(/shown before every line had a winner.*Supplier A is /)
        expect(await realNames(req.canvass)).toEqual([...NAMES].sort())
        expect((await stateOf(req.canvass)).names_revealed_at).toBeNull()
    })

    it("covers again with the same letters, hiding the line that said which was who", async () => {
        const c = await as("dealOwner")
        await ok(cover(req.canvass, true), "cover")
        for (const who of VIEWERS) expect(await leaks(who, req), who).toEqual([])
        const rows = await ok(c.from("request_canvass_suppliers").select("supplier_name").eq("canvass_id", req.canvass), "rows")
        expect(rows.map((r) => r.supplier_name).sort()).toEqual(["Supplier A", "Supplier B", "Supplier C"])
    })

    it("shows the names when the last open line is cancelled, not only when it is won", async () => {
        await ok(pick(req.items[0], req.suppliers[0]), "pick")
        expect((await stateOf(req.canvass)).covered).toBe(true)
        await ok((await as("outsider")).rpc("purchase_request_set_item_status", { p_item_id: req.items[1], p_status: "cancelled" }), "cancel")
        expect((await stateOf(req.canvass)).covered).toBe(false)
    })

    it("shows the names when one pick wins every line", async () => {
        const all = await canvassed("All at once")
        await ok(cover(all.canvass, true), "cover")
        await ok((await as("outsider")).rpc("canvass_pick_supplier_for_all", { p_canvass_id: all.canvass, p_supplier_id: all.suppliers[0], p_reason: "Has both" }), "all")
        expect((await stateOf(all.canvass)).covered).toBe(false)
    })
})

const add = async (who, request, supplier) =>
    ok((await as(who)).rpc("canvass_add_supplier", { p_request_id: request, p_supplier: supplier, p_price: {} }), "add")
const nameOf = async (id) => (await ok(svc().from("request_canvass_suppliers").select("supplier_name").eq("id", id).single(), "name")).supplier_name
const lastCoverLine = async (request) =>
    ok(
        svc().from("purchase_request_messages").select("content, author_id").eq("request_id", request).eq("metadata->>event", "canvass_cover").order("created_at", { ascending: false }).limit(1).single(),
        "cover line",
    )

describe("added while the Canvass is being covered", () => {
    it("waits for the cover, takes a letter, and keeps its real name after the reveal", async () => {
        const req = await canvassed("Race")
        const covering = await sql().connect()
        let adding
        try {
            await covering.query("begin")
            await covering.query("select public._canvass_cover($1)", [req.canvass])
            adding = sql().query(
                "insert into public.request_canvass_suppliers (canvass_id, supplier_name, currency, sort_order, created_by) values ($1, 'Latecomer Goods', 'PHP', 3, $2) returning id",
                [req.canvass, ids.outsider],
            )
            await new Promise((resolve) => setTimeout(resolve, 500))
            await covering.query("commit")
        } finally {
            covering.release()
        }
        const { rows } = await adding
        expect(await nameOf(rows[0].id)).toBe("Supplier D")
        await ok(cover(req.canvass, false), "off")
        expect(await nameOf(rows[0].id)).toBe("Latecomer Goods")
    })
})

describe("the same supplier twice, and letters", () => {
    it("counts one supplier added by two people once, and says no name", async () => {
        const req = await canvassed("Twice", 1)
        await ok(svc().from("request_canvass_suppliers").delete().eq("id", req.suppliers[2]), "third off")
        await ok(cover(req.canvass, true), "cover")
        const again = await add("stageParticipant", req.id, { supplier_name: `  ${NAMES[0].toUpperCase()} ` })
        const refused = await pick(req.items[0], req.suppliers[0])
        expect(refused.error.message).toMatch(/same one/)
        expect(refused.error.message).not.toContain(NAMES[0])
        expect((await stateOf(req.canvass)).covered).toBe(true)
        // Two different ones are short of three, so the note that says why is taken.
        await ok((await as("outsider")).from("request_canvass_no_other_supplier").insert({ canvass_id: req.canvass, reason: "Only two sell it", actor_id: ids.outsider }).select(), "note")
        await ok(pick(req.items[0], req.suppliers[0]), "pick")
        expect(await nameOf(again.supplier.id)).toBe(`${NAMES[0].toUpperCase()} (2)`)
    })

    it("never gives a letter twice, and says who a removed one was", async () => {
        const req = await canvassed("Letters")
        await ok(cover(req.canvass, true), "cover")
        const gone = await add("outsider", req.id, { supplier_name: "Brixlow Works" })
        await ok((await as("outsider")).from("request_canvass_suppliers").delete().eq("id", gone.supplier.id), "remove")
        const next = await add("outsider", req.id, { supplier_name: "Harnby Goods" })
        expect([gone.supplier.supplier_name, next.supplier.supplier_name]).toEqual(["Supplier D", "Supplier E"])
        await ok(cover(req.canvass, false), "off")
        expect((await lastCoverLine(req.id)).content).toMatch(/Supplier D is Brixlow Works \(since removed\), Supplier E is Harnby Goods/)

        // Shown early, then every line is won: a change needs its own reason from here on.
        expect((await stateOf(req.canvass)).names_revealed_at).toBeNull()
        await ok(pick(req.items[0], req.suppliers[0]), "pick")
        await ok(pick(req.items[1], req.suppliers[1]), "pick")
        expect((await stateOf(req.canvass)).names_revealed_at).not.toBeNull()
        expect((await pick(req.items[0], req.suppliers[1])).error.message).toMatch(/new reason/)
    })

    it("writes the reveal's line with no author when no employee caused it", async () => {
        const req = await canvassed("Nobody")
        await ok(cover(req.canvass, true), "cover")
        await ok(pick(req.items[0], req.suppliers[0]), "pick")
        await sql().query("update public.purchase_request_items set status = 'cancelled' where id = $1", [req.items[1]])
        const line = await lastCoverLine(req.id)
        expect(line.author_id).toBeNull()
        expect(line.content).toMatch(/every line has a winner/)
    })
})

describe("revealed by someone who can't write the Canvass", () => {
    let sorId, component, request

    afterAll(async () => {
        await svc().from("request_canvasses").delete().eq("request_id", request)
        await svc().from("purchase_request_items").delete().eq("request_id", request)
        await svc().from("purchase_requests").delete().eq("id", request)
        await purgeCostingForSors([sorId])
        await svc().from("sales_opportunities").delete().eq("id", sorId)
    })

    it("still puts the winner's files on its Component", async () => {
        sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
        const matrix = await ok(svc().rpc("costing_open_matrix", { p_opportunity_id: sorId }), "matrix")
        const line = await ok(svc().from("costing_tender_lines").insert({ matrix_id: matrix, position: 1, tender_specification: "Trolley", quantity: 1 }).select("id").single(), "line")
        component = (await ok(svc().from("costing_components").insert({ tender_line_id: line.id, position: 1, name: "Trolley", quantity: 1 }).select("id").single(), "component")).id
        request = (await ok(svc().from("purchase_requests").insert({ opportunity_id: sorId, created_by: ids.dealOwner }).select("id").single(), "request")).id
        for (const [who, side] of [["outsider", "purchasing"], ["dealOwner", "sales"]]) {
            await ok(svc().from("purchase_request_members").upsert({ request_id: request, employee_id: ids[who], side }, { onConflict: "request_id,employee_id" }), "member")
        }
        const item = async (values) =>
            (await ok(svc().from("purchase_request_items").insert({ request_id: request, quantity: 1, requested_by: ids.dealOwner, ...values }).select("id").single(), "item")).id
        const won = await item({ source: "component", component_id: component, name: "Trolley" })
        const open = await item({ source: "new", name: "Strap" })
        const suppliers = []
        for (const n of [0, 1, 2]) {
            const added = await add("outsider", request, { supplier_name: NAMES[n] })
            suppliers.push(added.supplier.id)
        }
        const canvass = (await ok(svc().from("request_canvasses").select("id").eq("request_id", request).single(), "canvass")).id
        await save("outsider", suppliers[0], won, { brochure: FILES(0) }, 100)
        await ok(cover(canvass, true), "cover")
        await ok(pick(won, suppliers[0]), "pick")
        const documents = async () => JSON.stringify((await ok(svc().from("costing_components").select("documents").eq("id", component).single(), "documents")).documents)
        expect(await documents()).not.toContain("hidden-file-0")

        await ok((await as("dealOwner")).rpc("purchase_request_remove_item", { p_item_id: open }), "remove")
        expect((await stateOf(canvass)).covered).toBe(false)
        expect(await documents()).toContain("hidden-file-0")
    })
})
