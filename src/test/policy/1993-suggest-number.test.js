/**
 * "Suggest a number" in the S0 Evaluation (#1993): who may suggest and who may answer, that nothing changes
 * until the owner uses it, what each person is told, the file's read rule, and the history line of each step.
 *
 * The cast, on one SOR:
 *   outsider          Purchasing access          -> owns Acquire and Other costs; reads everything
 *   dealOwner         Deal Team, Sales band      -> owns the ABC and the offer; reads everything
 *   ipasSigner        the Final Acquire list     -> owns Final Acquire; reads everything
 *   hr                Always sees (flow setting) -> reads the ABC and the offer, is sent no cost
 *   stageParticipant  open Stage Participant     -> is sent no money
 *   ordinary          nobody                     -> sees nothing
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors, clearSeededCostRows } from "./support/costing.js"

const svc = () => serviceClient()
const BUCKET = "costing-suggestion-files"
const PDF = new Blob(["%PDF-1.4 made up"], { type: "application/pdf" })
const PART = "costing_component_costs"
const ROW = "costing_cost_rows"
const PRICE = "costing_tender_line_prices"
const MONEY = "costing_matrix_money"
const MATRIX = "costing_matrices"

let saleTypeId, flowId, stageId
let sorId, matrixId, lineId, partId, spareId, rowId
const sorIds = []
const files = []

const must = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const suggest = (who, table, row, column, amount, reason = "Fixture reason", file = {}) =>
    rpc(who, "costing_suggest", { p_table: table, p_row: row, p_column: column, p_amount: amount, p_reason: reason, p_file_path: file.path ?? null, p_file_name: file.name ?? null })
const suggested = async (...args) => {
    const { data, error } = await suggest(...args)
    if (error) throw new Error(`suggest as ${args[0]}: ${error.message}`)
    return data
}
const use = async (who, id, seen) => (await rpc(who, "costing_suggestion_use", { p_id: id, p_seen: seen })).error
const keep = async (who, id) => (await rpc(who, "costing_suggestion_keep", { p_id: id })).error
const rowOf = (id) => must(svc().from("costing_suggestions").select("*").eq("id", id).single(), "suggestion")
const openFor = async (who) =>
    must((await clientFor(who)).from("costing_suggestions").select("id, amount").eq("matrix_id", matrixId).eq("state", "open").order("suggested_at", { ascending: false }), `open as ${who}`)
const acquire = async (id = partId) => Number((await must(svc().from(PART).select("acquire_unit").eq("component_id", id).single(), "costs")).acquire_unit)
const history = async (who, table, row) => (await rpc(who, "costing_history", { p_opportunity_id: sorId, p_table: table, p_row: row })).data ?? []
const notices = (to, type) =>
    must(svc().from("notifications").select("title, message, sender_id, reference_id").eq("recipient_id", to).eq("type", type).eq("reference_id", sorId).order("created_at", { ascending: false }), "notifications")
const upload = async (who, folder) => {
    const path = `${folder}/${crypto.randomUUID()}-quote.pdf`
    const { error } = await (await clientFor(who)).storage.from(BUCKET).upload(path, PDF, { contentType: "application/pdf" })
    if (!error) files.push(path)
    return { path, name: "quote.pdf", error }
}
const canOpen = async (who, path) => Boolean((await (await clientFor(who)).storage.from(BUCKET).createSignedUrl(path, 60)).data?.signedUrl)
const part = async (position, name, cost) => {
    const id = (await must(svc().from("costing_components").insert({ tender_line_id: lineId, position, name, quantity: 2 }).select("id").single(), "component")).id
    await must(svc().from(PART).insert({ component_id: id, acquire_unit: cost }), "costs")
    return id
}

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await must(svc().from("sale_types").insert({ name: `${MARKER} Suggest` }).select("id").single(), "sale type")).id
    flowId = (await must(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await must(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Suggest Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    await must(
        svc().from("flow_access_settings").upsert({ flow_id: flowId, always_sees: [{ type: "employee", id: ids.hr }], always_edits: [] }, { onConflict: "flow_id" }),
        "always sees",
    )
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    sorIds.push(sorId)
    const visit = await must(svc().from("sor_stage_visits").select("id").eq("opportunity_id", sorId).single(), "visit")
    await must(
        svc().from("sor_stage_participants").insert({ opportunity_id: sorId, employee_id: ids.stageParticipant, source: "action", opened_visit_id: visit.id, until_rule: "stage_left" }),
        "participant window",
    )
    await must(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    await must(svc().from("costing_signer_lists").insert({ list_key: "final_acquire", employee_id: ids.ipasSigner }), "signer list")
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    matrixId = opened.data
    await clearSeededCostRows(matrixId)
    lineId = (await must(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Rescue boat", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "Tender Line")).id
    await must(svc().from(PRICE).upsert({ tender_line_id: lineId, abc_unit: 90000, final_offer_unit: 80000 }), "prices")
    partId = await part(1, "Hull", 5000)
    spareId = await part(2, "Trailer", 700)
    const added = await rpc("outsider", "costing_add_cost_row", { p_matrix_id: matrixId, p_description: "Labor", p_quantity: 3, p_category_key: "labor" })
    if (added.error) throw new Error(`costing_add_cost_row: ${added.error.message}`)
    rowId = added.data
    await must(svc().from(ROW).update({ acquire_unit: 1000 }).eq("id", rowId), "row amount")
})

afterAll(async () => {
    await sql().query(`delete from public.costing_suggestions where matrix_id = $1`, [matrixId])
    if (files.length) await svc().storage.from(BUCKET).remove(files.splice(0))
    await svc().from("notifications").delete().in("type", ["COSTING_SUGGESTION", "COSTING_SUGGESTION_ANSWERED"]).in("reference_id", sorIds)
    await svc().from("costing_signer_lists").delete().eq("employee_id", ids.ipasSigner)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await purgeCostingForSors(sorIds)
    await svc().from("sor_stage_participants").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_access_settings").delete().eq("flow_id", flowId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("who may suggest", () => {
    it("refuses someone who can't see the figure", async () => {
        for (const who of ["hr", "stageParticipant", "ordinary"]) {
            expect((await suggest(who, PART, partId, "acquire_unit", 4500)).error?.code, who).toBe("42501")
        }
        expect((await suggest("hr", PART, partId, "final_acquire_unit", 6000)).error?.code).toBe("42501")
        expect((await suggest("hr", ROW, rowId, "acquire_unit", 2000)).error?.code).toBe("42501")
        expect((await suggest("stageParticipant", PRICE, lineId, "final_offer_unit", 79000)).error?.code).toBe("42501")
    })

    it("refuses someone who can change the figure themselves", async () => {
        const { error } = await suggest("outsider", PART, partId, "acquire_unit", 4500)
        expect(error?.code).toBe("42501")
        expect(error.message).toMatch(/you can change this figure yourself/)
        expect((await suggest("dealOwner", PRICE, lineId, "abc_unit", 91000)).error?.code).toBe("42501")
    })

    it("refuses a suggestion with no number, no reason, the same number, or on a figure that takes none", async () => {
        const bad = [
            [partId, "acquire_unit", null, "Why"],
            [partId, "acquire_unit", -1, "Why"],
            [partId, "acquire_unit", 5000, "Why"],
            [partId, "acquire_unit", 4500, "   "],
            [partId, "acquire_unit", 4500, "x".repeat(501)],
            [partId, "odoo_unit", 4500, "Why"],
        ]
        for (const [row, column, amount, reason] of bad) {
            expect((await suggest("ipasSigner", PART, row, column, amount, reason)).error?.code, `${column} ${amount} ${reason.slice(0, 5)}`).toBe("22023")
        }
        expect(await openFor("outsider")).toEqual([])
    })

    it("nobody writes one straight, or answers one straight", async () => {
        const client = await clientFor("ipasSigner")
        const { error } = await client.from("costing_suggestions").insert({ matrix_id: matrixId, table_name: PART, row_id: partId, column_name: "acquire_unit", amount: 1, reason: "x" })
        expect(error?.code).toBe("42501")
        expect((await client.from("costing_suggestions").update({ state: "used" }).eq("matrix_id", matrixId)).error?.code).toBe("42501")
    })
})

describe("a suggestion on an Acquire", () => {
    let first, second

    it("changes nothing, tells the owner without the amount or the reason, and writes the history", async () => {
        first = await suggested("dealOwner", PART, partId, "acquire_unit", 4600, "  Dealer quoted lower ")
        expect(await acquire()).toBe(5000)
        const row = await rowOf(first)
        expect(row).toMatchObject({ state: "open", reason: "Dealer quoted lower", suggested_by: ids.dealOwner, answered_by: null })
        expect([Number(row.was), Number(row.amount)]).toEqual([5000, 4600])
        const [notice] = await notices(ids.outsider, "COSTING_SUGGESTION")
        expect(notice).toMatchObject({ sender_id: ids.dealOwner, title: "A number is suggested" })
        expect(notice.message).toMatch(/^Deal Owner suggests a number for Acquire of Hull\./)
        expect(notice.message).not.toMatch(/4,?600|5,?000|Dealer/)
        const line = (await history("outsider", PART, partId)).find((e) => e.detail.said === "Suggested a number")
        expect(line).toMatchObject({ actor_id: ids.dealOwner, detail: { column: "acquire_unit", old: 5000, new: 4600, reason: "Dealer quoted lower" } })
    })

    it("keeps two on one figure, newest first", async () => {
        second = await suggested("ipasSigner", PART, partId, "acquire_unit", 4700)
        expect((await openFor("outsider")).map((s) => s.id)).toEqual([second, first])
    })

    it("is sent only to those who are sent the figure, and so is its history", async () => {
        expect(await openFor("dealOwner")).toHaveLength(2)
        for (const who of ["hr", "stageParticipant", "ordinary"]) {
            expect(await openFor(who), who).toEqual([])
            expect((await history(who, PART, partId)).filter((e) => e.detail.said), who).toEqual([])
        }
    })

    it("is answered only by someone who may change the figure, never by whoever suggested it", async () => {
        for (const who of ["dealOwner", "ipasSigner", "stageParticipant", "ordinary"]) {
            expect((await use(who, first, 5000))?.code, who).toBe("42501")
            expect((await keep(who, first))?.code, who).toBe("42501")
        }
        expect(await acquire()).toBe(5000)
    })

    it("Keep mine leaves the figure and the other suggestion, tells whoever suggested, and the history names both", async () => {
        expect(await keep("outsider", second)).toBeNull()
        expect(await acquire()).toBe(5000)
        expect((await openFor("outsider")).map((s) => s.id)).toEqual([first])
        const [notice] = await notices(ids.ipasSigner, "COSTING_SUGGESTION_ANSWERED")
        expect(notice).toMatchObject({ title: "Your suggested number was not used", sender_id: ids.outsider })
        expect(notice.message).not.toMatch(/\d/)
        const line = (await history("outsider", PART, partId)).find((e) => e.detail.said === "Kept their own number over a suggested one")
        expect(line).toMatchObject({ actor_id: ids.outsider, detail: { suggested_by: ids.ipasSigner, old: 5000, new: 5000 } })
        expect(line.detail.suggested_by_name).toBeTruthy()
        expect((await keep("outsider", second))?.code).toBe("22023")
    })

    it("Use it is refused when the figure is not the one the owner saw", async () => {
        const error = await use("outsider", first, 4999)
        expect(error?.code).toBe("22023")
        expect(error.message).toMatch(/the figure has changed/)
        expect((await use("outsider", first, null))?.code).toBe("22023")
        expect((await rowOf(first)).state).toBe("open")
    })

    it("Use it changes the figure as the owner, closes the others, tells everyone who suggested, and the history names both", async () => {
        const other = await suggested("ipasSigner", PART, partId, "acquire_unit", 4800)
        expect(await use("outsider", first, 5000)).toBeNull()
        expect(await acquire()).toBe(4600)
        expect(await rowOf(first)).toMatchObject({ state: "used", answered_by: ids.outsider })
        expect((await rowOf(other)).state).toBe("closed")
        expect(await openFor("outsider")).toEqual([])
        expect((await notices(ids.dealOwner, "COSTING_SUGGESTION_ANSWERED"))[0]).toMatchObject({ title: "Your suggested number was used" })
        expect((await notices(ids.ipasSigner, "COSTING_SUGGESTION_ANSWERED"))[0]).toMatchObject({ title: "Your suggested number was closed" })
        const lines = await history("dealOwner", PART, partId)
        const used = lines.find((e) => e.detail.said === "Used a suggested number")
        expect(used).toMatchObject({ actor_id: ids.outsider, detail: { suggested_by: ids.dealOwner, old: 5000, new: 4600 } })
        expect(used.detail.suggested_by_name).toBeTruthy()
        // The ordinary edit's own line is there too, by the owner.
        expect(lines.some((e) => !e.detail.said && e.actor_id === ids.outsider && Number(e.detail.new) === 4600)).toBe(true)
        expect((await use("outsider", first, 4600))?.code).toBe("22023")
    })

    it("closes when its row is removed, and says so", async () => {
        const id = await suggested("dealOwner", PART, spareId, "acquire_unit", 650)
        const removed = await (await clientFor("outsider")).from("costing_components").delete().eq("id", spareId)
        expect(removed.error).toBeNull()
        expect((await rowOf(id)).state).toBe("closed")
        expect((await notices(ids.dealOwner, "COSTING_SUGGESTION_ANSWERED"))[0].message).toMatch(/^Its row was removed/)
    })
})

describe("the other figures", () => {
    it("an Other costs amount becomes one lot of the suggested number", async () => {
        expect((await suggest("dealOwner", ROW, rowId, "acquire_unit", 3000)).error?.code).toBe("22023")
        const id = await suggested("dealOwner", ROW, rowId, "acquire_unit", 2800)
        expect(await use("outsider", id, 3000)).toBeNull()
        const row = await must(svc().from(ROW).select("acquire_unit, quantity").eq("id", rowId).single(), "row")
        expect([Number(row.acquire_unit), Number(row.quantity)]).toEqual([2800, 1])
    })

    it("the price side suggests an offer and Sales uses it", async () => {
        const id = await suggested("hr", PRICE, lineId, "final_offer_unit", 81000)
        expect((await use("outsider", id, 80000))?.code).toBe("42501")
        expect(await use("dealOwner", id, 80000)).toBeNull()
        const price = await must(svc().from(PRICE).select("final_offer_unit").eq("tender_line_id", lineId).single(), "price")
        expect(Number(price.final_offer_unit)).toBe(81000)
    })

    it("Purchasing suggests an ABC and Sales uses it", async () => {
        const id = await suggested("outsider", PRICE, lineId, "abc_unit", 88000)
        expect((await notices(ids.dealOwner, "COSTING_SUGGESTION"))[0].message).toMatch(/suggests a number for ABC of Rescue boat\./)
        expect((await use("outsider", id, 90000))?.code).toBe("42501")
        expect(await use("dealOwner", id, 90000)).toBeNull()
        const price = await must(svc().from(PRICE).select("abc_unit").eq("tender_line_id", lineId).single(), "price")
        expect(Number(price.abc_unit)).toBe(88000)
    })

    it("a blank ABC total takes one too", async () => {
        await must(svc().from(MATRIX).update({ abc_mode: "total_only", abc_total: null }).eq("id", matrixId), "total mode")
        const id = await suggested("outsider", MATRIX, matrixId, "abc_total", 95000)
        expect(await use("dealOwner", id, null)).toBeNull()
        const matrix = await must(svc().from(MATRIX).select("abc_total").eq("id", matrixId).single(), "matrix")
        expect(Number(matrix.abc_total)).toBe(95000)
        await must(svc().from(MATRIX).update({ abc_mode: "by_line" }).eq("id", matrixId), "line mode")
    })

    it("a Final Acquire is the decider list's to use", async () => {
        await must(svc().from(PART).update({ final_acquire_unit: 7000 }).eq("component_id", partId), "final acquire")
        const id = await suggested("dealOwner", PART, partId, "final_acquire_unit", 6900)
        expect(await notices(ids.ipasSigner, "COSTING_SUGGESTION")).toHaveLength(1)
        expect((await use("outsider", id, 7000))?.code).toBe("42501")
        expect(await use("ipasSigner", id, 7000)).toBeNull()
        const costs = await must(svc().from(PART).select("final_acquire_unit, acquire_unit").eq("component_id", partId).single(), "costs")
        expect([Number(costs.final_acquire_unit), Number(costs.acquire_unit)]).toEqual([6900, 4600])
    })

    it("Marketing takes one only from someone who may not type it", async () => {
        for (const who of ["dealOwner", "ipasSigner", "outsider"]) {
            expect((await suggest(who, MONEY, matrixId, "marketing", 100)).error?.message, who).toMatch(/you can change this figure yourself/)
        }
        expect((await suggest("hr", MONEY, matrixId, "marketing", 100)).error?.code).toBe("42501")
    })
})

describe("the file", () => {
    it("goes in the uploader's own folder only", async () => {
        expect((await upload("dealOwner", ids.outsider)).error).toBeTruthy()
        expect((await upload("dealOwner", ids.dealOwner)).error).toBeNull()
    })

    it("must be the suggester's own upload, once", async () => {
        const mine = await upload("dealOwner", ids.dealOwner)
        expect((await suggest("ipasSigner", PART, partId, "acquire_unit", 4100, "Why", mine)).error?.code).toBe("22023")
        expect((await suggest("dealOwner", PART, partId, "acquire_unit", 4100, "Why", { path: `${ids.dealOwner}/nothing.pdf`, name: "x" })).error?.code).toBe("22023")
        await suggested("dealOwner", PART, partId, "acquire_unit", 4100, "Why", mine)
        expect((await suggest("dealOwner", PART, partId, "acquire_unit", 4200, "Why", mine)).error?.code).toBe("22023")
    })

    it("opens for those who are sent the figure, and nobody else", async () => {
        const [path] = files.slice(-1)
        for (const who of ["dealOwner", "outsider", "ipasSigner"]) expect(await canOpen(who, path), who).toBe(true)
        for (const who of ["hr", "stageParticipant", "ordinary"]) expect(await canOpen(who, path), who).toBe(false)
    })
})

describe("a decided evaluation", () => {
    const decide = (verdict) => must(svc().from("costing_bid_decisions").insert({ matrix_id: matrixId, verdict, reason: "Fixture", final_offer_total: 1, decided_by: ids.ipasSigner }).select("id").single(), verdict)
    const undecide = () => must(svc().from("costing_bid_decisions").update({ cleared_at: new Date().toISOString(), cleared_reason: "Fixture" }).eq("matrix_id", matrixId).is("cleared_at", null), "clear")

    it("Revise sends it back to be worked on, so its suggestions stay", async () => {
        await decide("revise")
        expect(await openFor("outsider")).toHaveLength(1)
        await undecide()
    })

    for (const verdict of ["no_go", "go"]) {
        it(`${verdict} closes the open ones, tells whoever made them, and takes no new one`, async () => {
            const id = (await openFor("outsider"))[0]?.id ?? (await suggested("dealOwner", PART, partId, "acquire_unit", 4300))
            await decide(verdict)
            expect(await rowOf(id)).toMatchObject({ state: "closed", answered_by: ids.ipasSigner })
            expect(await acquire()).toBe(4600)
            expect((await notices(ids.dealOwner, "COSTING_SUGGESTION_ANSWERED"))[0].message).toMatch(/^The S0 Evaluation was decided/)
            const line = (await history("dealOwner", PART, partId)).find((e) => e.detail.suggestion === id && /closed/.test(e.detail.said))
            expect(line).toMatchObject({ actor_id: ids.ipasSigner, detail: { suggested_by: ids.dealOwner } })
            const { error } = await suggest("dealOwner", PART, partId, "acquire_unit", 4300)
            expect(error?.code).toBe("22023")
            expect(error.message).toMatch(/decided/)
            expect((await use("outsider", id, 4600))?.code).toBe("22023")
            await undecide()
        })
    }

    it("takes suggestions again once the decision is cleared", async () => {
        expect((await suggest("dealOwner", PART, partId, "acquire_unit", 4300)).error).toBeNull()
    })
})
