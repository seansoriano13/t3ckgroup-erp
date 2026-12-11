/**
 * Issue #1400 (spec #1399, ADR 0037): the SOR's own Date of Award, Date of PDI and Date of Delivery show on
 * the Calendar as all-day SOR_DATE entries, seen only by people who can see the SOR.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const AWARD = "2032-03-10"
const PDI = "2032-03-17"
const DELIVERY = "2032-03-24"
const FROM = "2032-03-01"
const TO = "2032-03-31"
let sorId
const sorIds = []

const sorDates = async (who, from = FROM, to = TO) => {
    const { data, error } = await (await clientFor(who)).rpc("calendar_entries", { p_from: from, p_to: to, p_include_pending: false })
    if (error) throw new Error(`calendar_entries as ${who}: ${error.message}`)
    return data.filter((r) => r.kind === "SOR_DATE" && r.group_id === sorId)
}
const setDates = (patch) => svc().from("sales_opportunities").update(patch).eq("id", sorId)

beforeAll(async () => {
    await ensureCastLoaded()
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sorIds.push(sorId)
    const { error } = await setDates({ date_of_award: AWARD, date_of_pdi: PDI, date_of_delivery: DELIVERY })
    if (error) throw new Error(error.message)
})

afterAll(async () => {
    await svc().from("sales_opportunities").delete().in("id", sorIds)
})

describe("calendar_entries() SOR_DATE branch for the SOR's own dates", () => {
    it("gives the deal team one all-day entry per filled date, named after the SOR and the date", async () => {
        const rows = await sorDates("dealOwner")
        expect(rows.map((r) => [r.details.field_label, r.manila_date]).sort()).toEqual([
            ["Date of Award", AWARD],
            ["Date of Delivery", DELIVERY],
            ["Date of PDI", PDI],
        ])
        for (const r of rows) {
            expect(r.all_day).toBe(true)
            expect(r.details.opportunity_id).toBe(sorId)
            expect(r.title).toContain(r.details.field_label)
        }
        expect(new Set(rows.map((r) => r.id)).size).toBe(3)
    })

    it("keeps the same ids from one call to the next", async () => {
        const a = (await sorDates("dealOwner")).map((r) => r.id).sort()
        const b = (await sorDates("dealOwner")).map((r) => r.id).sort()
        expect(a).toEqual(b)
    })

    it("shows a super admin the dates too", async () => {
        expect(await sorDates("superAdmin")).toHaveLength(3)
    })

    it("gives someone who cannot see the SOR nothing at all", async () => {
        expect(await sorDates("outsider")).toHaveLength(0)
    })

    it("only lists the dates inside the window", async () => {
        const rows = await sorDates("dealOwner", "2032-03-15", "2032-03-20")
        expect(rows.map((r) => r.details.field_label)).toEqual(["Date of PDI"])
    })

    it("leaves out a date that is not filled in", async () => {
        await setDates({ date_of_pdi: null })
        expect((await sorDates("dealOwner")).map((r) => r.details.field_label).sort()).toEqual(["Date of Award", "Date of Delivery"])
        await setDates({ date_of_pdi: PDI })
    })

    it("shows none for a deleted or scratch SOR", async () => {
        for (const flag of ["is_deleted", "is_scratch"]) {
            await setDates({ [flag]: true })
            expect(await sorDates("dealOwner")).toHaveLength(0)
            await setDates({ [flag]: false })
        }
        expect(await sorDates("dealOwner")).toHaveLength(3)
    })

    it("shows none for a Lost SOR", async () => {
        const lost = (await svc().from("crm_pipeline_stages").select("code").eq("is_lost", true).limit(1).maybeSingle()).data
        if (!lost) return
        const before = (await svc().from("sales_opportunities").select("status").eq("id", sorId).single()).data.status
        const moved = await setDates({ status: lost.code })
        if (moved.error) throw new Error(moved.error.message)
        expect(await sorDates("dealOwner")).toHaveLength(0)
        await setDates({ status: before })
    })
})
