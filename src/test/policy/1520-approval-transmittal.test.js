/**
 * Transmittal checks through the approval engine (#1520, spec #1508, ADR 0057): the shared contract suite for the type, plus
 * the checks only the Transmittal has. The same answer leaves the same stages, signatures, history and refusals through the
 * engine as through the old functions.
 * 20270102116000_1520_approval_transmittal.sql
 *
 * Cast: `warehouse` prepares the slips and is on the Warehouse and Check by lists (so the preparer's refusal is proven against
 * someone who could otherwise sign); `dealOwner` is on the Warehouse, Technical and Check by lists (the co-signer, and the first
 * Check by); `technical` is on the Technical list; `checkByTwo` is on the Check by list only (the one asked at the second Check
 * by); `ordinary` is on no list and cannot read a slip.
 *
 * The contract's slip is Warehouse-only and waits at the second Check by. The checks below use a slip with every step.
 */
import { describe, it, expect, afterAll, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"
import { raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const TYPE = "transmittal"
const LISTS = [
    ["warehouse", "transmittal_warehouse"],
    ["dealOwner", "transmittal_warehouse"],
    ["dealOwner", "transmittal_technical"],
    ["technical", "transmittal_technical"],
    ["checkByTwo", "transmittal_check_by"],
    ["dealOwner", "transmittal_check_by"],
    ["warehouse", "transmittal_check_by"],
]

let poSeq = 0
const nextPo = () => `P7${String(50000 + (poSeq += 1)).padStart(6, "0")}`
const odooCopy = (po) => ({
    po: { id: 791000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
    supplier: { id: 553, name: "Scorpe Technologies", contact: null },
    lines: [{ line_id: 781000 + poSeq * 10, product_id: 5350, name: "Cutter", quantity: 6, unit: "Unit", price_unit: 1250, price_subtotal: 7500, taxes: [], analytic: [], brand: "SCORPE" }],
    receipts: { status: "pending", done: 0, total: 1 },
    bills: { count: 0, draft: 0 },
})

async function raiseIpas() {
    const po = nextPo()
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po, p_priority: "high", p_source: "local", p_purpose: "inventory", p_sor_ids: [], p_remarks: null, p_odoo_copy: odooCopy(po),
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    return data
}

const HEADER = { origin: "purchasing", check_warehouse: true, check_technical: true, priority: "high", entity: "T3ck Trading" }
const breakers = []

/** A submitted slip with one P0 line, prepared by `warehouse`. */
async function submittedSlip(header = {}) {
    const ipas = await raiseIpas()
    const { data: made, error } = await rpc("warehouse", "transmittal_create", {
        p_fields: { ...HEADER, ...header },
        p_product_ids: [],
        p_reference_ids: [],
        p_lines: [{ kind: "po_line", ipas_id: ipas.id, odoo_po_line_id: ipas.odoo_copy.lines[0].line_id, quantity: 6 }],
    })
    if (error) throw new Error(`transmittal_create: ${error.message}`)
    const { error: submitError } = await rpc("warehouse", "transmittal_submit", { p_transmittal_id: made.id })
    if (submitError) throw new Error(`transmittal_submit: ${submitError.message}`)
    return made.id
}

const slipRow = async (id) => (await svc().from("transmittals").select("*").eq("id", id).single()).data
const stageRow = async (id, stage) => (await svc().from("transmittal_stages").select("*").eq("transmittal_id", id).eq("stage", stage).single()).data
const linesOf = async (id) => (await svc().from("transmittal_lines").select("*").eq("transmittal_id", id).order("position")).data ?? []

async function rate(who, slip, rating = "gc") {
    const lines = await linesOf(slip)
    return rpc(who, "transmittal_rate", {
        p_transmittal_id: slip,
        p_line_ratings: lines.map((line) => ({ line_id: line.id, rating, remark: rating === "na" ? "Cracked" : null })),
    })
}

const answerAs = (who, slip, step, a, reason = null, detail = {}, extra = {}) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: slip, p_step: step, p_answer: a, p_reason: reason, p_detail: detail, ...extra })
const signDetail = (other, extra = {}) => ({ other_signer_id: ids[other], other_signer_name: null, remarks: null, no_pictures_reason: "none", ...extra })
const view = async (who, slip) => (await rpc(who, "approval_for_record", { p_type: TYPE, p_record: slip })).data
const engineRows = async (id) => {
    const { data: approvals } = await svc().from("approvals").select("*").eq("type_key", TYPE).eq("record_id", id).order("round")
    const ap = approvals ?? []
    const { data: answers } = ap.length
        ? await svc().from("approval_answers").select("*").in("approval_id", ap.map((a) => a.id)).order("answered_at")
        : { data: [] }
    return { approvals: ap, answers: answers ?? [] }
}
const bells = async (id, type) => (await svc().from("notifications").select("recipient_id, type, message").eq("reference_id", id).eq("type", type)).data ?? []
const pending = async (id) => (await svc().from("transmittal_pending_notices").select("*").eq("transmittal_id", id)).data ?? []

/** Warehouse-only slip: Warehouse checking signed, Odoo receipt recorded, first Check by given by `dealOwner`. */
async function openAtSecondCheck() {
    const slip = await submittedSlip({ check_technical: false })
    await toAwaitingCheck(slip)
    const first = await rpc("dealOwner", "transmittal_check", { p_transmittal_id: slip, p_slot: 1 })
    if (first.error) throw new Error(`first check by: ${first.error.message}`)
    // The contract counts answer notices from here on; the ones earlier steps made are not part of it.
    await svc().from("notifications").delete().eq("reference_id", slip).like("type", "%_ANSWERED")
    return slip
}
async function toAwaitingCheck(slip) {
    const rated = await rate("warehouse", slip)
    if (rated.error) throw new Error(`rate: ${rated.error.message}`)
    const done = await rpc("warehouse", "transmittal_complete_stage", {
        p_transmittal_id: slip, p_stage: "warehouse_checking", p_other_signer_id: ids.dealOwner, p_other_signer_name: null, p_remarks: null, p_no_pictures_reason: "none",
    })
    if (done.error) throw new Error(`checking: ${done.error.message}`)
    const odoo = await rpc("warehouse", "transmittal_received_in_odoo", { p_transmittal_id: slip, p_ref: `WH/IN/E-${slip.slice(0, 6)}` })
    if (odoo.error) throw new Error(`odoo: ${odoo.error.message}`)
}

const setup = async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    for (const [who, listKey] of LISTS) {
        const { error } = await svc().from("ipas_signer_lists").upsert({ list_key: listKey, employee_id: ids[who] }, { onConflict: "list_key,employee_id" })
        if (error) throw new Error(`Seeding ${listKey}: ${error.message}`)
    }
}
const cleanUp = async () => {
    for (const name of breakers.splice(0)) await sql().query(`drop trigger if exists ${name} on public.transmittals`)
    await sql().query(`drop function if exists public._approval_break_transmittal_for_test()`)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    for (const [who, listKey] of LISTS) {
        if (["dealOwner", "warehouse"].includes(who)) await svc().from("ipas_signer_lists").delete().eq("list_key", listKey).eq("employee_id", ids[who])
    }
    await purgeEngine(TYPE)
}

runApprovalContract({
    typeKey: TYPE,
    stepKey: "check_by_second", // the contract answers one step; the stages and the first Check by have their own tests below
    yes: "approved",
    no: null, // the co-signer's Decline is not a step answer; it is checked below
    asked: "checkByTwo",
    notAsked: "ordinary",
    cannotRead: "ordinary",
    canChange: true,
    silentBells: 0, // the old way tells people from the app, not from the database
    oldBell: false,
    setup,
    teardown: cleanUp,
    open: () => openAtSecondCheck(),
    fields: async (id) => {
        const row = await slipRow(id)
        return row.state === "closed" ? { state: "approved", by: row.check_by_second_id, reason: null } : { state: "waiting", by: null, reason: null }
    },
    breakApply: async (id) => {
        // The module refuses the next write to this slip only.
        const name = `approval_break_transmittal_${breakers.length}`
        await sql().query(`
            create or replace function public._approval_break_transmittal_for_test() returns trigger language plpgsql as
            $$ begin raise exception 'the module refuses on purpose'; end $$;
            create trigger ${name} before update on public.transmittals
              for each row when (new.id = '${id}' and old.state = 'awaiting_check') execute function public._approval_break_transmittal_for_test();`)
        breakers.push(name)
    },
    bells: (id, who) => bells(id, "TRANSMITTAL_APPROVAL_NEEDED").then((rows) => rows.filter((r) => r.recipient_id === ids[who])),
    oldPath: async (id, who) => rpc(who, "transmittal_check", { p_transmittal_id: id, p_slot: 2 }),
    oldFieldWrite: async (id) => {
        const { error } = await svc().from("transmittals")
            .update({ check_by_second_id: ids.checkByTwo, check_by_second_at: new Date().toISOString(), state: "closed", closed_at: new Date().toISOString() })
            .eq("id", id)
        if (error) throw error
    },
    twoStep: {
        steps: ["warehouse_checking", "check_by_first", "check_by_second"],
        open: () => submittedSlip({ check_technical: false }),
        answerFirst: async (id) => {
            await toAwaitingCheck(id)
        },
        answerLast: async (id) => {
            const first = await rpc("dealOwner", "transmittal_check", { p_transmittal_id: id, p_slot: 1 })
            if (first.error) throw first.error
            const second = await rpc("checkByTwo", "transmittal_check", { p_transmittal_id: id, p_slot: 2 })
            if (second.error) throw second.error
        },
    },
})

describe("The Transmittal through the engine", () => {
    beforeAll(async () => {
        await setup()
        await setMode(TYPE, "live")
    })
    afterAll(async () => {
        await setMode(TYPE, "off")
        await cleanUp()
    })

    it("takes a slip from submitted to closed through every step, each asked of its own list", async () => {
        const slip = await submittedSlip()
        expect((await view("warehouse", slip)).state).toBe("waiting")
        // Asked at Warehouse checking: the Warehouse list, not Technical and not outsiders.
        const waits = async (who) => ((await rpc(who, "approval_waiting_for_me", { p_type: TYPE })).data ?? []).some((r) => r.record_id === slip)
        expect(await waits("dealOwner")).toBe(true)
        expect(await waits("technical")).toBe(false)
        expect(await waits("ordinary")).toBe(false)

        // A step cannot be signed before its turn, nor with unrated lines.
        expect((await answerAs("technical", slip, "technical_inspection", "approved", null, signDetail("dealOwner"))).error?.message).toMatch(/not the one waiting/)
        const unrated = await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))
        expect(unrated.error?.message).toMatch(/still need a GC or NA rating/)
        expect((await slipRow(slip)).state).toBe("warehouse_checking")
        expect((await engineRows(slip)).answers).toHaveLength(0)

        expect((await rate("warehouse", slip)).error).toBeNull()
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
        expect((await slipRow(slip)).state).toBe("warehouse_releasing")
        expect((await answerAs("warehouse", slip, "warehouse_releasing", "approved", null, signDetail("technical"))).error).toBeNull()
        expect((await slipRow(slip)).state).toBe("technical_inspection")
        expect((await rate("technical", slip)).error).toBeNull()
        expect((await answerAs("technical", slip, "technical_inspection", "approved", null, signDetail("dealOwner", { remarks: "Inspected" }))).error).toBeNull()
        expect((await slipRow(slip)).state).toBe("awaiting_check")
        expect((await stageRow(slip, "technical_inspection")).remarks).toBe("Inspected")

        // Check by: a PO slip waits for the Odoo receipt, the preparer never signs, and the second signer is never the first.
        expect((await answerAs("dealOwner", slip, "check_by_first", "approved")).error?.message).toMatch(/Received in Odoo/)
        expect((await rpc("warehouse", "transmittal_received_in_odoo", { p_transmittal_id: slip, p_ref: "WH/IN/E-1" })).error).toBeNull()
        expect((await answerAs("warehouse", slip, "check_by_first", "approved")).error?.code).toBe("42501")
        expect((await answerAs("dealOwner", slip, "check_by_second", "approved")).error?.message).toMatch(/not the one waiting/)
        expect((await answerAs("dealOwner", slip, "check_by_first", "approved")).error).toBeNull()
        expect((await answerAs("dealOwner", slip, "check_by_second", "approved")).error?.code).toBe("42501")
        expect((await answerAs("checkByTwo", slip, "check_by_second", "approved")).error).toBeNull()

        const row = await slipRow(slip)
        expect(row).toMatchObject({ state: "closed", check_by_first_id: ids.dealOwner, check_by_second_id: ids.checkByTwo })
        const { approvals, answers } = await engineRows(slip)
        expect(approvals.map((a) => a.state)).toEqual(["approved"])
        expect(answers.filter((a) => a.cleared_at === null).map((a) => a.step_key)).toEqual(
            expect.arrayContaining(["warehouse_checking", "warehouse_releasing", "technical_inspection", "check_by_first", "check_by_second"]))
        expect(await bells(slip, "TRANSMITTAL_APPROVAL_ANSWERED")).toEqual(expect.arrayContaining([expect.objectContaining({ recipient_id: ids.warehouse })]))
    })

    it("lets an NA line through: it never blocks closing", async () => {
        const slip = await submittedSlip({ check_technical: false })
        expect((await rate("warehouse", slip, "na")).error).toBeNull()
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
        expect((await rpc("warehouse", "transmittal_received_in_odoo", { p_transmittal_id: slip, p_ref: "WH/IN/E-2" })).error).toBeNull()
        expect((await answerAs("dealOwner", slip, "check_by_first", "approved")).error).toBeNull()
        expect((await answerAs("checkByTwo", slip, "check_by_second", "approved")).error).toBeNull()
        expect((await slipRow(slip)).state).toBe("closed")
    })

    it("holds a stage signature's notices for the quick-undo window, and a quick undo tells nobody", async () => {
        const slip = await submittedSlip({ check_technical: false })
        expect((await rate("warehouse", slip, "na")).error).toBeNull()
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
        const held = await pending(slip)
        expect(held).toHaveLength(1)
        const types = held[0].notices.map((n) => n.type)
        expect(types).toEqual(expect.arrayContaining(["TRANSMITTAL_APPROVAL_NEEDED", "TRANSMITTAL_CONFIRM_SIGNATURE", "TRANSMITTAL_NA_RAISED"]))
        // Nothing was sent yet; the hold the old app asks for is already in place.
        expect(await bells(slip, "TRANSMITTAL_APPROVAL_NEEDED")).toHaveLength(1) // the one told at Submit (the Warehouse list), not this signature
        expect((await rpc("warehouse", "transmittal_hold_notices", { p_transmittal_id: slip, p_stage: "warehouse_checking" })).error).toBeNull()
        expect(await pending(slip)).toHaveLength(1)

        const undone = await rpc("warehouse", "transmittal_quick_undo", { p_transmittal_id: slip, p_stage: "warehouse_checking" })
        expect(undone.error).toBeNull()
        expect((await pending(slip)).every((p) => p.cancelled_at)).toBe(true)
        expect((await slipRow(slip)).state).toBe("warehouse_checking")
        // The Approval is back at the stage, the signature kept as cleared.
        expect((await view("warehouse", slip)).state).toBe("waiting")
        const cleared = (await svc().from("transmittal_cleared_signatures").select("*").eq("transmittal_id", slip)).data ?? []
        expect(cleared).toHaveLength(1)
        expect(cleared[0]).toMatchObject({ kind: "stage", stage: "warehouse_checking", signer_id: ids.warehouse })
    })

    it("takes a stage signature back through the engine, with a reason, keeping the cleared signature", async () => {
        const slip = await submittedSlip({ check_technical: false })
        expect((await rate("warehouse", slip)).error).toBeNull()
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
        const back = (who, reason) =>
            rpc(who, "approval_take_back", { p_type: TYPE, p_record: slip, p_step: "warehouse_checking", p_reason: reason })
        expect((await back("ordinary", "Signed by mistake")).error).not.toBeNull()
        expect((await back("warehouse", " ")).error?.code).toBe("22023")
        expect((await back("warehouse", "Signed by mistake")).error).toBeNull()
        expect((await slipRow(slip)).state).toBe("warehouse_checking")
        expect((await stageRow(slip, "warehouse_checking")).completed_at).toBeNull()
        const cleared = (await svc().from("transmittal_cleared_signatures").select("*").eq("transmittal_id", slip)).data ?? []
        expect(cleared).toHaveLength(1)
        expect(cleared[0]).toMatchObject({ stage: "warehouse_checking", cleared_by: ids.warehouse, cleared_reason: "Signed by mistake" })
        const { answers } = await engineRows(slip)
        expect(answers.every((a) => a.cleared_at !== null)).toBe(true)
        // And it can be signed again.
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
    })

    it("takes the later Check by back first, and refuses undoing the first while the second stands", async () => {
        const slip = await openAtSecondCheck()
        expect((await answerAs("checkByTwo", slip, "check_by_second", "approved")).error).toBeNull()
        expect((await slipRow(slip)).state).toBe("closed")
        const back = (who, step) =>
            rpc(who, "approval_take_back", { p_type: TYPE, p_record: slip, p_step: step, p_reason: "Wrong slip" })
        expect((await back("dealOwner", "check_by_first")).error?.message).toMatch(/second Check by first/)
        expect((await back("checkByTwo", "check_by_second")).error).toBeNull()
        const row = await slipRow(slip)
        expect(row).toMatchObject({ state: "awaiting_check", check_by_second_id: null, check_by_first_id: ids.dealOwner })
        expect((await view("checkByTwo", slip)).state).toBe("waiting")
        const cleared = (await svc().from("transmittal_cleared_signatures").select("*").eq("transmittal_id", slip)).data ?? []
        expect(cleared.map((c) => [c.kind, c.slot])).toEqual([["check_by", 2]])
    })

    it("lets the co-signer Confirm, or Decline with a reason, without moving the Approval", async () => {
        const slip = await submittedSlip({ check_technical: false })
        expect((await rate("warehouse", slip)).error).toBeNull()
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
        const stage = await stageRow(slip, "warehouse_checking")
        const cosign = (who, a, reason = null) => answerAs(who, slip, "warehouse_checking", a, reason, { cosign: true })

        expect((await cosign("dealOwner", "declined")).error?.message).toMatch(/needs a reason/)
        expect((await cosign("technical", "approved")).error?.code).toBe("42501") // only the co-signer
        const declined = await cosign("dealOwner", "declined", "That is not my signature")
        expect(declined.error).toBeNull()
        const afterDecline = await stageRow(slip, "warehouse_checking")
        expect(afterDecline.second_signature_declined).toBe(true)
        expect((await slipRow(slip)).state).toBe("awaiting_check")
        let { approvals, answers } = await engineRows(slip)
        expect(approvals.map((a) => a.state)).toEqual(["waiting"])
        const mine = answers.filter((a) => a.step_key === "cosign:warehouse_checking")
        expect(mine).toHaveLength(1)
        expect(mine[0]).toMatchObject({ answer: "declined", reason: "That is not my signature", answered_by: ids.dealOwner })
        // The person who signed hears it, with the reason.
        const told = await bells(slip, "TRANSMITTAL_APPROVAL_ANSWERED")
        expect(told.find((n) => n.recipient_id === ids.warehouse)?.message).toMatch(/That is not my signature/)

        // A change of mind: Confirm. The earlier answer is kept, marked cleared.
        expect((await cosign("dealOwner", "approved")).error).toBeNull()
        ;({ answers } = await engineRows(slip))
        const all = answers.filter((a) => a.step_key === "cosign:warehouse_checking")
        expect(all).toHaveLength(2)
        expect(all.filter((a) => a.cleared_at === null).map((a) => a.answer)).toEqual(["approved"])
        const after = await stageRow(slip, "warehouse_checking")
        expect(after.second_confirmed).toBe(true)
        expect(after.second_signature_declined).toBe(false)
        expect(stage.id).toBe(after.id)
    })

    it("hands the old stage, Check by and co-signer functions to the engine once Live, and says what they returned before", async () => {
        const slip = await submittedSlip({ check_technical: false })
        expect((await rate("warehouse", slip)).error).toBeNull()
        const done = await rpc("warehouse", "transmittal_complete_stage", {
            p_transmittal_id: slip, p_stage: "warehouse_checking", p_other_signer_id: ids.dealOwner, p_other_signer_name: null, p_remarks: null, p_no_pictures_reason: "none",
        })
        expect(done.error).toBeNull()
        expect(done.data).toMatchObject({ id: slip, stage: "warehouse_checking", state: "awaiting_check", notify_next_ids: [], notify_confirm_id: null, notify_na_ids: [] })
        const { answers } = await engineRows(slip)
        expect(answers.filter((a) => a.step_key === "warehouse_checking" && a.cleared_at === null)).toHaveLength(1)
        // The co-signer's decline through the old function needs a reason now.
        const stage = await stageRow(slip, "warehouse_checking")
        expect((await rpc("dealOwner", "transmittal_confirm_signature", { p_stage_id: stage.id, p_confirm: false })).error?.message).toMatch(/needs a reason/)
        const ok = await rpc("dealOwner", "transmittal_confirm_signature", { p_stage_id: stage.id, p_confirm: false, p_reason: "Wrong person" })
        expect(ok.error).toBeNull()
        expect(ok.data).toMatchObject({ confirmed: false, notify_id: null })
    })

    it("catches an old-path undo, so the Approval is back at the stage with its answer cleared", async () => {
        const slip = await submittedSlip({ check_technical: false })
        expect((await rate("warehouse", slip)).error).toBeNull()
        expect((await answerAs("warehouse", slip, "warehouse_checking", "approved", null, signDetail("dealOwner"))).error).toBeNull()
        const undone = await rpc("warehouse", "transmittal_undo_signature", {
            p_transmittal_id: slip, p_kind: "stage", p_reason: "Signed by mistake", p_stage: "warehouse_checking",
        })
        expect(undone.error).toBeNull()
        const { approvals, answers } = await engineRows(slip)
        expect(approvals.map((a) => a.state)).toEqual(["waiting"])
        expect(answers.every((a) => a.cleared_at !== null)).toBe(true)
    })
})
