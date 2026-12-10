/**
 * Purchasing answers each product's Compliance Requirements, and the notices (#1589, spec #1579): who writes the
 * answer (the Purchasing side or a Super Admin), that a product needing no kinds takes none, that the Compliance
 * Officer changing the kinds resets it, who is told and who never is, and that every change is in the history.
 *
 *   dealOwner     Deal Team (Sales band)        -> refused an answer; hears "Supplier doesn't have it"
 *   outsider      Purchasing access, named the Purchasing Incharge -> writes the answer; hears when kinds are marked
 *   ipasSigner    Admin sub-department, the Compliance Officer     -> sets the kinds; refused the supplier's answer
 *   superAdmin    Super Admin                    -> may do both; never told of their own change
 *   technical     Technical in-charge            -> refused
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
const OWN_FILE = "https://res.cloudinary.com/demo/raw/upload/v1/supplier-cert.pdf"
const TYPES = ["COSTING_COMPLIANCE_REQUIRED", "COSTING_SUPPLIER_LACKS_CERT"]

let saleTypeId, flowId, stageId, sor, matrix, lineA, productA, productB, productC, kindA, kindB
const sorIds = []

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

const kinds = (who, component, kindIds, note = null) =>
    clientFor(who).then((c) => c.rpc("costing_set_compliance_requirements", { p_component_id: component, p_answer: "kinds", p_kind_ids: kindIds, p_note: note }))
const none = (who, component) => clientFor(who).then((c) => c.rpc("costing_set_compliance_requirements", { p_component_id: component, p_answer: "none" }))
const supplier = (who, component, answerValue, note = null) =>
    clientFor(who).then((c) => c.rpc("costing_set_supplier_answer", { p_component_id: component, p_answer: answerValue, p_note: note }))
const stored = (component) => asSvc(svc().from("costing_components").select("*").eq("id", component).single(), "product")
const notices = (type) =>
    asSvc(svc().from("notifications").select("recipient_id, sender_id, reference_id, title, message").eq("type", type).eq("reference_id", sor), "notices")
const clearNotices = () => asSvc(svc().from("notifications").delete().in("type", TYPES).eq("reference_id", sor), "clear notices")
const setIncharge = (employeeId) => asSvc(svc().from("costing_matrices").update({ purchasing_incharge_id: employeeId }).eq("id", matrix), "purchasing incharge")

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    await asSvc(svc().from("employees").update({ sub_department: "Admin" }).eq("id", ids.ipasSigner), "admin sub-department")
    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} Supplier Answer` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} SA Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    sorIds.push(sor)
    matrix = (await svc().rpc("costing_open_matrix", { p_opportunity_id: sor })).data
    await asSvc(svc().from("costing_matrices").update({ compliance_officer_id: ids.ipasSigner, purchasing_incharge_id: ids.outsider }).eq("id", matrix), "incharges")
    lineA = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrix, position: 1, tender_specification: "Line A", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "line A")).id
    const products = await asSvc(
        svc().from("costing_components").insert([{ tender_line_id: lineA, position: 1, name: "Hose", quantity: 1 }, { tender_line_id: lineA, position: 2, name: "Gauge", quantity: 1 }, { tender_line_id: lineA, position: 3, name: "Valve", quantity: 1 }]).select("id, position").order("position"),
        "products",
    )
    ;[productA, productB, productC] = products.map((p) => p.id)
    kindA = (await asSvc(svc().from("ipas_options").insert({ list: "compliance_kind", label: `${MARKER} DENR` }).select("id").single(), "kind A")).id
    kindB = (await asSvc(svc().from("ipas_options").insert({ list: "compliance_kind", label: `${MARKER} MARINA` }).select("id").single(), "kind B")).id
})

afterAll(async () => {
    await svc().from("employees").update({ sub_department: null }).eq("id", ids.ipasSigner)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await purgeCostingForSors(sorIds)
    await svc().from("notifications").delete().in("type", [...TYPES, "COSTING_COMPLIANCE_OFFICER_NAMED"]).in("reference_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("ipas_options").delete().in("id", [kindA, kindB])
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("who writes Purchasing's answer", () => {
    it("lets Purchasing and a Super Admin answer a product that needs kinds, with a note", async () => {
        expect((await kinds("ipasSigner", productA, [kindA])).error).toBeNull()
        for (const [who, value] of [["outsider", "checking"], ["superAdmin", "has"], ["outsider", "lacks"]]) {
            expect((await supplier(who, productA, value, `${who} note`)).error, who).toBeNull()
            expect(await stored(productA), who).toMatchObject({ pr_answer: value, pr_note: `${who} note` })
        }
        expect(await stored(productA)).toMatchObject({ pr_by: ids.outsider })
    })

    it("refuses the Compliance Officer, the Deal Team and everyone else, by the function and by a direct write", async () => {
        for (const who of ["ipasSigner", "dealOwner", "technical", "checkByTwo"]) {
            expect((await supplier(who, productA, "has")).error?.code, who).toBe(NOT_ALLOWED)
        }
        for (const who of ["dealOwner", "ipasSigner", "outsider", "technical"]) {
            const direct = await tryUpdate(await clientFor(who), "costing_components", productA, { pr_answer: "has" })
            expect(direct.affected, who).toBe(0)
        }
    })

    it("refuses an answer on a product that needs no kinds, or has not been answered", async () => {
        expect((await none("ipasSigner", productB)).error).toBeNull()
        const refusedNone = await supplier("outsider", productB, "checking")
        expect(refusedNone.error?.code).toBe(INVALID)
        expect(refusedNone.error?.message).toMatch(/needs no Compliance Requirements kinds/)
        const refusedOpen = await supplier("outsider", productC, "checking")
        expect(refusedOpen.error?.code).toBe(INVALID)
        const direct = await asSvc(svc().from("costing_components").update({ pr_answer: "checking" }).eq("id", productB).select("id"), "direct").catch((error) => error)
        expect(direct).toBeInstanceOf(Error)
    })

    it("refuses an answer that is not one of the three", async () => {
        expect((await supplier("outsider", productA, "maybe")).error?.code).toBe(INVALID)
    })

    it("adds and removes the supplier's certificate, with the IPAS link check", async () => {
        const client = await clientFor("outsider")
        const added = await client.rpc("costing_add_supplier_file", { p_component_id: productA, p_url: OWN_FILE, p_file_name: "supplier-cert.pdf" })
        expect(added.error).toBeNull()
        expect((await stored(productA)).pr_files).toHaveLength(1)
        expect((await client.rpc("costing_add_supplier_file", { p_component_id: productA, p_url: "https://example.com/c.pdf" })).error?.code).toBe(INVALID)
        expect((await (await clientFor("dealOwner")).rpc("costing_add_supplier_file", { p_component_id: productA, p_url: OWN_FILE })).error?.code).toBe(NOT_ALLOWED)
        expect((await (await clientFor("outsider")).rpc("costing_add_supplier_file", { p_component_id: productB, p_url: OWN_FILE })).error?.code).toBe(INVALID)
        expect((await client.rpc("costing_remove_supplier_file", { p_component_id: productA, p_file_id: added.data.id })).error).toBeNull()
        expect((await stored(productA)).pr_files).toEqual([])
    })
})

describe("the reset", () => {
    it("puts Purchasing's answer back to not answered when the Compliance Officer changes the kinds", async () => {
        await supplier("outsider", productA, "has", "kept?")
        expect((await kinds("ipasSigner", productA, [kindA, kindB])).error).toBeNull()
        expect(await stored(productA)).toMatchObject({ pr_answer: null, pr_note: null, pr_files: [], pr_by: null, pr_at: null })
    })

    it("keeps Purchasing's answer when only the Compliance Officer's note changes", async () => {
        await supplier("outsider", productA, "has")
        expect((await kinds("ipasSigner", productA, [kindA, kindB], "a new note")).error).toBeNull()
        expect(await stored(productA)).toMatchObject({ pr_answer: "has", cr_note: "a new note" })
    })

    it("clears it when the product becomes None needed", async () => {
        expect((await none("ipasSigner", productA)).error).toBeNull()
        expect(await stored(productA)).toMatchObject({ cr_answer: "none", pr_answer: null, pr_note: null, pr_files: [] })
    })
})

describe("the notices", () => {
    it("tells the Purchasing Incharge once per save that marks or changes kinds, and opens the SOR", async () => {
        await clearNotices()
        expect((await kinds("ipasSigner", productC, [kindA])).error).toBeNull()
        const first = await notices("COSTING_COMPLIANCE_REQUIRED")
        expect(first).toHaveLength(1)
        expect(first[0]).toMatchObject({ recipient_id: ids.outsider, sender_id: ids.ipasSigner, reference_id: sor })
        expect(JSON.stringify(first)).not.toMatch(/₱|PHP|\d{2,}\.\d{2}/)
        expect((await kinds("ipasSigner", productC, [kindA, kindB])).error).toBeNull()
        expect(await notices("COSTING_COMPLIANCE_REQUIRED")).toHaveLength(2)
    })

    it("does not tell anyone for None needed, a note-only change, or when nobody is named", async () => {
        await clearNotices()
        await kinds("ipasSigner", productC, [kindA, kindB], "only a note")
        await none("ipasSigner", productB)
        expect(await notices("COSTING_COMPLIANCE_REQUIRED")).toEqual([])
        await setIncharge(null)
        await kinds("ipasSigner", productB, [kindA])
        expect(await notices("COSTING_COMPLIANCE_REQUIRED")).toEqual([])
        await setIncharge(ids.outsider)
    })

    it("never tells the person who made the change", async () => {
        await clearNotices()
        // The Purchasing incharge must have Purchasing access, so the Super Admin is given it for this one test.
        await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.superAdmin), "purchasing flag for the Super Admin")
        try {
            await setIncharge(ids.superAdmin)
            expect((await kinds("superAdmin", productB, [kindB])).error).toBeNull()
            expect(await notices("COSTING_COMPLIANCE_REQUIRED")).toEqual([])
        } finally {
            await setIncharge(ids.outsider)
            await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.superAdmin)
        }
    })

    it("tells the Deal Owner when Purchasing answers Supplier doesn't have it, and only then", async () => {
        await clearNotices()
        await supplier("outsider", productC, "checking")
        await supplier("outsider", productC, "has")
        expect(await notices("COSTING_SUPPLIER_LACKS_CERT")).toEqual([])
        expect((await supplier("outsider", productC, "lacks")).error).toBeNull()
        const lacks = await notices("COSTING_SUPPLIER_LACKS_CERT")
        expect(lacks).toHaveLength(1)
        expect(lacks[0]).toMatchObject({ recipient_id: ids.dealOwner, sender_id: ids.outsider, reference_id: sor })
        expect(lacks[0].message).toMatch(/Valve/)
        expect(JSON.stringify(lacks)).not.toMatch(/₱|PHP|\d{2,}\.\d{2}/)
    })

    it("does not tell a Deal Owner who gave the answer, or a deleted employee", async () => {
        await clearNotices()
        await supplier("superAdmin", productC, "lacks", "again")
        await supplier("superAdmin", productC, "checking")
        await asSvc(svc().from("employees").update({ is_deleted: true }).eq("id", ids.dealOwner), "delete deal owner")
        try {
            await supplier("superAdmin", productC, "lacks")
        } finally {
            await asSvc(svc().from("employees").update({ is_deleted: false }).eq("id", ids.dealOwner), "restore deal owner")
        }
        expect(await notices("COSTING_SUPPLIER_LACKS_CERT")).toEqual([])
    })
})

describe("history and the approval", () => {
    it("writes every answer change to the history and does not clear Evaluation approved", async () => {
        await asSvc(svc().from("costing_signoffs").insert({ matrix_id: matrix, role: "evaluation_approved", signed_by: ids.head }), "approve")
        await supplier("outsider", productC, "has", "with proof")
        await supplier("outsider", productC, "lacks")
        const live = await asSvc(svc().from("costing_signoffs").select("id").eq("matrix_id", matrix).eq("role", "evaluation_approved").is("cleared_at", null), "approval")
        expect(live).toHaveLength(1)
        const history = (await (await clientFor("superAdmin")).rpc("costing_history", { p_opportunity_id: sor, p_table: "costing_components", p_row: productC })).data
        const changes = history.filter((e) => e.detail.column === "pr_answer")
        expect(changes.length).toBeGreaterThanOrEqual(2)
        expect(changes[0]).toMatchObject({ actor_id: ids.outsider, kind: "changed" })
    })

    it("is readable without money by the Compliance Officer", async () => {
        const read = (await (await clientFor("ipasSigner")).rpc("costing_matrix_read", { p_opportunity_id: sor })).data
        expect(read.tables.costing_components.some((c) => "pr_answer" in c)).toBe(true)
        expect(JSON.stringify(read)).not.toMatch(/acquire_unit|abc_unit|final_offer_unit/)
    })
})
