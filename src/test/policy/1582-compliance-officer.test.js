/**
 * Compliance Officer and the Compliance Requirements column (#1582, spec #1579): who may name the one Admin employee
 * who answers Compliance Requirements per product, who may write an answer (only that person or a Super Admin), what
 * the database refuses, that the officer reads the S0 Evaluation without money, and that every change lands in the
 * history without clearing "Evaluation approved".
 *
 *   dealOwner        Deal Team (Sales band)           -> may name the officer, may not name a non-Admin one
 *   outsider         Purchasing access                -> may name the officer; not the officer, so refused an answer
 *   superAdmin       Super Admin                      -> may name the officer and may answer
 *   ipasSigner       Admin sub-department, named      -> answers, reads without money, can write nothing else
 *   technical        Technical in-charge              -> refused an answer; verdict rules unchanged
 *   checkByTwo       participant window, no band      -> refused naming
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { tryUpdate } from "./support/access.js"
import { purgeCostingForSors } from "./support/costing.js"

const svc = () => serviceClient()
const NOT_ALLOWED = "42501"
const INVALID = "22023"
const OWN_FILE = "https://res.cloudinary.com/demo/raw/upload/v1/cert.pdf"

let saleTypeId, flowId, stageId, sor, matrix, lineA, productA, productB, kindActive, kindRetired
const sorIds = []

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

const name = async (who, employeeId) => {
    const { data, error } = await (await clientFor(who)).from("costing_matrices").update({ compliance_officer_id: employeeId }).eq("id", matrix).select("id")
    return error ? { ok: false, code: error.code, message: error.message } : { ok: true, affected: data.length }
}
const setOfficer = (employeeId) => asSvc(svc().from("costing_matrices").update({ compliance_officer_id: employeeId }).eq("id", matrix), "set officer")
const answer = async (who, component, args) => (await clientFor(who)).rpc("costing_set_compliance_requirements", { p_component_id: component, ...args })
const stored = async (component) => asSvc(svc().from("costing_components").select("*").eq("id", component).single(), "product")

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    await asSvc(svc().from("employees").update({ sub_department: " Admin " }).eq("id", ids.ipasSigner), "admin sub-department")
    await asSvc(svc().from("employees").update({ sub_department: "Technical" }).eq("id", ids.technical), "technical sub-department")
    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} Compliance Officer` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} CO Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    sorIds.push(sor)
    const visit = await asSvc(svc().from("sor_stage_visits").select("id").eq("opportunity_id", sor).single(), "visit")
    await asSvc(svc().from("sor_stage_participants").insert({ opportunity_id: sor, employee_id: ids.checkByTwo, source: "action", opened_visit_id: visit.id, until_rule: "stage_left" }), "participant window")
    matrix = (await svc().rpc("costing_open_matrix", { p_opportunity_id: sor })).data
    lineA = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrix, position: 1, tender_specification: "Line A", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "line A")).id
    const products = await asSvc(svc().from("costing_components").insert([{ tender_line_id: lineA, position: 1, name: "Hose", quantity: 1 }, { tender_line_id: lineA, position: 2, name: "Gauge", quantity: 1 }]).select("id, position").order("position"), "products")
    ;[productA, productB] = products.map((p) => p.id)
    kindActive = (await asSvc(svc().from("ipas_options").insert({ list: "compliance_kind", label: `${MARKER} DENR` }).select("id").single(), "active kind")).id
    kindRetired = (await asSvc(svc().from("ipas_options").insert({ list: "compliance_kind", label: `${MARKER} Old`, active: false }).select("id").single(), "retired kind")).id
})

afterAll(async () => {
    await svc().from("employees").update({ sub_department: null }).eq("id", ids.ipasSigner)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await purgeCostingForSors(sorIds)
    await svc().from("sor_stage_participants").delete().in("opportunity_id", sorIds)
    await svc().from("notifications").delete().eq("type", "COSTING_COMPLIANCE_OFFICER_NAMED").in("reference_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("ipas_options").delete().in("id", [kindActive, kindRetired])
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("who may name the Compliance Officer", () => {
    it("lets the Deal Team, Purchasing and a Super Admin name an Admin employee", async () => {
        for (const who of ["dealOwner", "outsider", "superAdmin"]) {
            await setOfficer(null)
            expect(await name(who, ids.ipasSigner), who).toEqual({ ok: true, affected: 1 })
        }
    })

    it("refuses a participant with no band", async () => {
        await setOfficer(null)
        const refused = await name("checkByTwo", ids.ipasSigner)
        expect(refused).toMatchObject({ ok: false, code: NOT_ALLOWED })
        expect(refused.message).toBe("costing_band:costing_matrices.compliance_officer_id:sales,purchasing")
    })

    it("refuses an employee who is not in the Admin sub-department, in plain words", async () => {
        for (const who of [ids.dealOwner, ids.technical, ids.head]) {
            const { error } = await (await clientFor("dealOwner")).from("costing_matrices").update({ compliance_officer_id: who }).eq("id", matrix)
            expect(error?.code, who).toBe(INVALID)
            expect(error?.message, who).toBe("costing_requirements: the Compliance Officer must be an employee in the Admin sub-department")
        }
    })

    it("tells the person named once, never the person who named them, and opens the SOR", async () => {
        await setOfficer(null)
        await asSvc(svc().from("notifications").delete().eq("type", "COSTING_COMPLIANCE_OFFICER_NAMED").eq("reference_id", sor), "clear notices")
        expect(await name("dealOwner", ids.ipasSigner)).toEqual({ ok: true, affected: 1 })
        const notices = await asSvc(svc().from("notifications").select("recipient_id, sender_id, reference_id").eq("type", "COSTING_COMPLIANCE_OFFICER_NAMED").eq("reference_id", sor), "notices")
        expect(notices).toEqual([{ recipient_id: ids.ipasSigner, sender_id: ids.dealOwner, reference_id: sor }])
    })
})

describe("who may write a product's Compliance Requirements", () => {
    it("lets the named Compliance Officer mark None needed and pick kinds", async () => {
        await setOfficer(ids.ipasSigner)
        expect((await answer("ipasSigner", productA, { p_answer: "none" })).error).toBeNull()
        expect(await stored(productA)).toMatchObject({ cr_answer: "none", cr_kind_ids: [], cr_by: ids.ipasSigner })
        expect((await answer("ipasSigner", productA, { p_answer: "kinds", p_kind_ids: [kindActive], p_note: "Client asked" })).error).toBeNull()
        expect(await stored(productA)).toMatchObject({ cr_answer: "kinds", cr_kind_ids: [kindActive], cr_note: "Client asked" })
    })

    it("lets a Super Admin answer", async () => {
        expect((await answer("superAdmin", productB, { p_answer: "none" })).error).toBeNull()
    })

    it("refuses everyone else, by the function and by a direct write", async () => {
        for (const who of ["dealOwner", "outsider", "technical", "checkByTwo"]) {
            const { error } = await answer(who, productA, { p_answer: "none" })
            expect(error?.code, who).toBe(NOT_ALLOWED)
        }
        for (const who of ["dealOwner", "outsider", "ipasSigner", "technical"]) {
            const direct = await tryUpdate(await clientFor(who), "costing_components", productA, { cr_answer: "none" })
            // A refusal is an error, or an update that reaches no row: neither writes the answer.
            expect(direct.affected, who).toBe(0)
        }
        expect((await stored(productA)).cr_answer).not.toBe(null)
    })

    it("refuses to answer while no Compliance Officer is named, except for a Super Admin", async () => {
        await setOfficer(null)
        try {
            // Someone who can read the S0 Evaluation is told what to do; an Admin employee not yet named cannot read it at all.
            const { error } = await answer("dealOwner", productA, { p_answer: "none" })
            expect(error?.code).toBe(NOT_ALLOWED)
            expect(error?.message).toBe("costing_requirements: name the Compliance Officer first")
            expect((await answer("ipasSigner", productA, { p_answer: "none" })).error?.code).toBe(NOT_ALLOWED)
            expect((await answer("superAdmin", productA, { p_answer: "none" })).error).toBeNull()
        } finally {
            await setOfficer(ids.ipasSigner)
        }
    })

    it("does not offer a retired kind for a new answer, but keeps one an old answer holds", async () => {
        const refused = await answer("ipasSigner", productB, { p_answer: "kinds", p_kind_ids: [kindRetired] })
        expect(refused.error?.code).toBe(INVALID)
        await asSvc(svc().from("ipas_options").update({ active: true }).eq("id", kindRetired), "reactivate")
        expect((await answer("ipasSigner", productB, { p_answer: "kinds", p_kind_ids: [kindRetired] })).error).toBeNull()
        await asSvc(svc().from("ipas_options").update({ active: false }).eq("id", kindRetired), "retire")
        expect((await answer("ipasSigner", productB, { p_answer: "kinds", p_kind_ids: [kindRetired, kindActive] })).error).toBeNull()
        expect((await stored(productB)).cr_kind_ids).toContain(kindRetired)
    })

    it("keeps the answers when the Compliance Officer changes", async () => {
        expect((await answer("ipasSigner", productA, { p_answer: "none" })).error).toBeNull()
        await setOfficer(null)
        try {
            expect((await stored(productA)).cr_answer).toBe("none")
        } finally {
            await setOfficer(ids.ipasSigner)
        }
    })
})

describe("certificate files", () => {
    it("adds and removes a file, with the IPAS link check", async () => {
        const client = await clientFor("ipasSigner")
        const added = await client.rpc("costing_add_requirement_file", { p_component_id: productA, p_url: OWN_FILE, p_file_name: "cert.pdf" })
        expect(added.error).toBeNull()
        expect((await stored(productA)).cr_files).toHaveLength(1)
        const foreign = await client.rpc("costing_add_requirement_file", { p_component_id: productA, p_url: "https://example.com/cert.pdf" })
        expect(foreign.error?.code).toBe(INVALID)
        expect(foreign.error?.message).toBe("costing_requirements: attach a file you uploaded here, not a link to another site")
        const refused = await (await clientFor("outsider")).rpc("costing_add_requirement_file", { p_component_id: productA, p_url: OWN_FILE })
        expect(refused.error?.code).toBe(NOT_ALLOWED)
        const removed = await client.rpc("costing_remove_requirement_file", { p_component_id: productA, p_file_id: added.data.id })
        expect(removed.error).toBeNull()
        expect((await stored(productA)).cr_files).toEqual([])
    })
})

describe("the officer's read, the history and the approval", () => {
    it("reads the S0 Evaluation at the participant tier, with no money", async () => {
        const client = await clientFor("ipasSigner")
        expect((await client.rpc("costing_tier", { p_opportunity_id: sor })).data).toBe("participant")
        const read = (await client.rpc("costing_matrix_read", { p_opportunity_id: sor })).data
        expect(Object.keys(read.tables)).not.toContain("costing_matrix_money")
        expect(read.tables.costing_components.some((c) => "cr_answer" in c)).toBe(true)
        expect(JSON.stringify(read)).not.toMatch(/acquire_unit|abc_unit|final_offer_unit/)
    })

    it("lets the officer write nothing but the column", async () => {
        const client = await clientFor("ipasSigner")
        // A refusal is an error, or an update that reaches no row.
        expect((await tryUpdate(client, "costing_components", productA, { name: "Renamed" })).affected).toBe(0)
        expect((await tryUpdate(client, "costing_components", productA, { compliance: "complies" })).affected).toBe(0)
        const matrixWrite = await client.from("costing_matrices").update({ abc_total: 5 }).eq("id", matrix).select("id")
        expect(matrixWrite.error ? matrixWrite.error.code : matrixWrite.data.length).toBeOneOf([NOT_ALLOWED, 0])
    })

    it("writes every change to the history with who, and does not clear Evaluation approved", async () => {
        await asSvc(svc().from("costing_signoffs").insert({ matrix_id: matrix, role: "evaluation_approved", signed_by: ids.head }), "approve")
        await answer("ipasSigner", productB, { p_answer: "none" })
        await answer("ipasSigner", productB, { p_answer: "kinds", p_kind_ids: [kindActive], p_note: "Why" })
        const live = await asSvc(svc().from("costing_signoffs").select("id").eq("matrix_id", matrix).eq("role", "evaluation_approved").is("cleared_at", null), "approval")
        expect(live).toHaveLength(1)
        const history = (await (await clientFor("superAdmin")).rpc("costing_history", { p_opportunity_id: sor, p_table: "costing_components", p_row: productB })).data
        const changes = history.filter((e) => e.detail.column === "cr_answer")
        expect(changes.length).toBeGreaterThanOrEqual(2)
        expect(changes[0]).toMatchObject({ actor_id: ids.ipasSigner, kind: "changed" })
    })
})
