/**
 * SOR membership and field values follow SOR access: only people who can edit
 * the SOR add members or call people in, and its form and Stage Field values
 * are written only by callers with access to it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

let saleTypeId, flowId, stageId, stageFieldId, formFieldId
let sorId, otherSorId, visitId, otherVisitId
const svc = () => serviceClient()

async function visitOf(id) {
    const { data, error } = await svc().from("sor_stage_visits").select("id").eq("opportunity_id", id).single()
    if (error) throw new Error(error.message)
    return data.id
}

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Membership` }).select("id").single()).data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    stageId = (await svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Membership Stage`, sort_order: 10 }).select("id").single()).data.id
    const sf = await svc().from("flow_stage_fields").insert({ stage_id: stageId, label: `${MARKER} f`, source: "custom", field_type: "text", is_required: false }).select("id").single()
    if (sf.error) throw new Error(sf.error.message)
    stageFieldId = sf.data.id
    const ff = await svc().from("flow_form_fields").insert({ flow_id: flowId, source: "custom", label: `${MARKER} form`, field_type: "text", is_required: false }).select("id").single()
    if (ff.error) throw new Error(ff.error.message)
    formFieldId = ff.data.id

    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    otherSorId = await makeSor({ registeredBy: ids.closingSales, dealOwnerId: ids.closingSales, saleTypeId, flowStageId: stageId })
    visitId = await visitOf(sorId)
    otherVisitId = await visitOf(otherSorId)
    await svc().from("sor_form_values").insert({ opportunity_id: sorId, field_id: formFieldId, value: "seed" })
})

afterAll(async () => {
    const sorIds = [sorId, otherSorId]
    await svc().from("sor_stage_participants").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunity_members").delete().in("opportunity_id", sorIds)
    await svc().from("sor_form_values").delete().in("opportunity_id", sorIds)
    await svc().from("sor_stage_field_values").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_form_fields").delete().eq("id", formFieldId)
    await svc().from("flow_stage_fields").delete().eq("id", stageFieldId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

const participant = (employeeId, opened) => ({
    opportunity_id: sorId, employee_id: employeeId, source: "action", opened_visit_id: opened, until_rule: "stage_left",
})

describe("sor_stage_participants insert", () => {
    it("refuses a caller who is not on the SOR", async () => {
        const c = await clientFor("outsider")
        const { error } = await c.from("sor_stage_participants").insert(participant(ids.outsider, visitId))
        expect(error?.code).toBe("42501")
    })
    it("lets the Deal Owner call someone in on a visit of the SOR", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sor_stage_participants").insert(participant(ids.ordinary, visitId))
        expect(error).toBeNull()
    })
    it("refuses a visit of a different SOR", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sor_stage_participants").insert(participant(ids.ordinary, otherVisitId))
        expect(error).not.toBeNull()
    })
})

describe("sales_opportunity_members insert", () => {
    it("refuses a caller who is not on the SOR", async () => {
        const c = await clientFor("outsider")
        const { error } = await c.from("sales_opportunity_members").insert({ opportunity_id: sorId, employee_id: ids.outsider, added_by: ids.outsider })
        expect(error?.code).toBe("42501")
    })
    it("lets the Deal Owner add a member as themselves", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sales_opportunity_members").insert({ opportunity_id: sorId, employee_id: ids.ordinary, added_by: ids.dealOwner })
        expect(error).toBeNull()
    })
    it("lets Closing Sales, who has full access but does not edit the SOR, add a member", async () => {
        await svc().from("sales_opportunities").update({ closing_sales_id: ids.closingSales }).eq("id", sorId)
        const c = await clientFor("closingSales")
        const { error } = await c.from("sales_opportunity_members").insert({ opportunity_id: sorId, employee_id: ids.hr, added_by: ids.closingSales })
        expect(error).toBeNull()
        await svc().from("sales_opportunities").update({ closing_sales_id: null }).eq("id", sorId)
    })
    it("refuses added_by set to someone else", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sales_opportunity_members").insert({ opportunity_id: sorId, employee_id: ids.outsider, added_by: ids.ordinary })
        expect(error).not.toBeNull()
    })
})

describe("sor_form_values", () => {
    it("is hidden from a caller who cannot see the SOR, and shown to the Deal Owner", async () => {
        const out = await (await clientFor("outsider")).from("sor_form_values").select("id").eq("opportunity_id", sorId)
        expect(out.error).toBeNull()
        expect(out.data).toEqual([])
        const owner = await (await clientFor("dealOwner")).from("sor_form_values").select("id").eq("opportunity_id", sorId)
        expect(owner.data.length).toBeGreaterThan(0)
    })
    it("refuses a write from a caller who is not on the SOR", async () => {
        const c = await clientFor("outsider")
        const { error } = await c.from("sor_form_values").upsert(
            { opportunity_id: sorId, field_id: formFieldId, value: "x", updated_by: ids.outsider },
            { onConflict: "opportunity_id,field_id" },
        )
        expect(error).not.toBeNull()
    })
    it("lets the Deal Owner write", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sor_form_values").upsert(
            { opportunity_id: sorId, field_id: formFieldId, value: "y", updated_by: ids.dealOwner },
            { onConflict: "opportunity_id,field_id" },
        )
        expect(error).toBeNull()
    })
})

describe("sor_stage_field_values", () => {
    const row = (updatedBy) => ({ opportunity_id: sorId, stage_visit_id: visitId, field_id: stageFieldId, value: "v", updated_by: updatedBy })

    it("refuses an insert from a caller who is not on the SOR", async () => {
        const c = await clientFor("outsider")
        const { error } = await c.from("sor_stage_field_values").insert(row(ids.outsider))
        expect(error).not.toBeNull()
    })
    it("refuses updated_by set to someone else", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sor_stage_field_values").insert(row(ids.ordinary))
        expect(error).not.toBeNull()
    })
    it("lets the Deal Owner insert", async () => {
        const c = await clientFor("dealOwner")
        const { error } = await c.from("sor_stage_field_values").insert(row(ids.dealOwner))
        expect(error).toBeNull()
    })
    it("leaves an existing row alone when an outsider updates or deletes it", async () => {
        const c = await clientFor("outsider")
        const upd = await c.from("sor_stage_field_values").update({ value: "changed" }).eq("opportunity_id", sorId).select()
        expect((upd.data || []).length).toBe(0)
        const del = await c.from("sor_stage_field_values").delete().eq("opportunity_id", sorId).select()
        expect((del.data || []).length).toBe(0)
        const { data } = await svc().from("sor_stage_field_values").select("value").eq("opportunity_id", sorId)
        expect(data.length).toBe(1)
        expect(data[0].value).toBe("v")
    })
})
