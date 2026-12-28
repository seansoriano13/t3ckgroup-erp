/**
 * Expected arrival on every IPAS (#2004, spec #2002).
 *
 * `outsider` holds Purchasing access and raises; `ipasSigner` holds Logistics access; `finance` reads
 * IPAS but sets no status; `ordinary` is nobody to it; `technical` is on the Transmittal Warehouse
 * list and, as a signer, can open an IPAS; `warehouse` is on that list only and cannot.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { FIXTURE_DOMAIN, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"
import { makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const manilaDay = (offset = 0) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * 86_400_000))
const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10) // eslint-disable-line local/no-iso-date-slice

let poSeq = 0
const lists = []
const sorIds = []

async function raise({ purpose = "inventory", sorIds: sors = [] } = {}) {
    const po = `P9${String(200400 + (poSeq += 1)).padStart(6, "0")}`
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "import",
        p_purpose: purpose,
        p_sor_ids: sors,
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 2004000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 9_200_000 + poSeq, name: "Arrival Supplier", contact: null },
            lines: [{ line_id: 2004500 + poSeq * 10, product_id: 7710, name: "Item 1", quantity: 10, unit: "Unit", price_unit: 100, price_subtotal: 1000, taxes: [], analytic: [], brand: null }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    return data
}

const setStep = async (ipas, step) => {
    const { error } = await rpc("outsider", "ipas_set_status", { p_ipas_id: ipas.id, p_step: step, p_reached_on: null })
    if (error) throw new Error(error.message)
}
const shipped = async (options) => {
    const ipas = await raise(options)
    await setStep(ipas, "shipped")
    return ipas
}
const setDay = (who, ipas, date, reason = null) => rpc(who, "ipas_set_expected_arrival", { p_ipas_id: ipas.id, p_date: date, p_reason: reason })
const skip = (who, ipas) => rpc(who, "ipas_skip_expected_arrival", { p_ipas_id: ipas.id })
const rowOf = async (ipas) => (await svc().from("ipas").select("expected_on, expected_skipped_on").eq("id", ipas.id).single()).data
const eventsOf = async (ipas, kind) => (await svc().from("ipas_events").select("*").eq("ipas_id", ipas.id).eq("kind", kind).order("created_at")).data
const noticesOf = async (ipas, type) => (await svc().from("notifications").select("*").eq("reference_id", ipas.id).eq("type", type)).data
const daily = async (today) => {
    const { error } = await svc().rpc("ipas_arrivals_daily", { p_today: today })
    if (error) throw new Error(error.message)
}
const calendar = async (who, ipas, from, to) => {
    const { data, error } = await rpc(who, "calendar_entries", { p_from: from, p_to: to, p_include_pending: false })
    if (error) throw new Error(error.message)
    return data.filter((r) => r.kind === "IPAS_ARRIVAL" && r.id === ipas.id)
}

beforeAll(async () => {
    await ensureCastLoaded()
    for (const [who, flag] of [["outsider", "has_purchasing_flow"], ["ipasSigner", "has_logistics_flow"], ["finance", "has_finance_flow"]]) {
        const { error } = await svc().from("employees").update({ [flag]: true }).eq("id", ids[who])
        if (error) throw error
    }
    for (const [who, key] of [["technical", "s1_approved"], ["technical", "transmittal_warehouse"], ["warehouse", "transmittal_warehouse"]]) {
        const { data, error } = await svc().from("ipas_signer_lists").insert({ list_key: key, employee_id: ids[who] }).select("id").single()
        if (error) throw error
        lists.push(data.id)
    }
})

afterAll(async () => {
    await svc().from("ipas_signer_lists").delete().in("id", lists)
    await svc().from("employees").update({ has_logistics_flow: false }).eq("id", ids.ipasSigner)
    await purgeFixtureIpas(`%@${FIXTURE_DOMAIN}`)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
})

describe("who sets the expected day", () => {
    it("lets Purchasing and Logistics, and refuses a reader, a stranger and a direct write", async () => {
        const ipas = await shipped()
        for (const who of ["finance", "ordinary"]) {
            expect((await setDay(who, ipas, manilaDay(5))).error?.code).toBe("42501")
            expect((await skip(who, ipas)).error?.code).toBe("42501")
        }
        await (await clientFor("outsider")).from("ipas").update({ expected_on: manilaDay(9) }).eq("id", ipas.id)
        expect((await rowOf(ipas)).expected_on).toBeNull()
        const forged = await (await clientFor("outsider")).from("ipas_expected_arrivals").insert({ ipas_id: ipas.id, new_on: manilaDay(9) })
        expect(forged.error).not.toBeNull()
        expect((await setDay("ipasSigner", ipas, manilaDay(5))).error).toBeNull()
        expect((await rowOf(ipas)).expected_on).toBe(manilaDay(5))
    })

    it("can be typed before Shipped, and not once Delivered", async () => {
        const ipas = await raise()
        expect((await setDay("outsider", ipas, manilaDay(30))).error).toBeNull()
        await setStep(ipas, "delivered")
        expect((await setDay("outsider", ipas, manilaDay(31), "Late truck")).error?.message).toContain("already delivered")
    })

    it("refuses a day before today or far away", async () => {
        const ipas = await shipped()
        expect((await setDay("outsider", ipas, manilaDay(-1))).error?.message).toContain("before today")
        expect((await setDay("outsider", ipas, manilaDay(800))).error?.message).toContain("two years")
        expect((await setDay("outsider", ipas, manilaDay())).error).toBeNull()
    })
})

describe("each change keeps the old day, the reason and who", () => {
    it("needs no reason the first time, needs one to change, and writes the history", async () => {
        const ipas = await shipped()
        expect((await setDay("outsider", ipas, manilaDay(5))).error).toBeNull()
        expect((await setDay("outsider", ipas, manilaDay(8), "  ")).error?.message).toContain("reason")
        expect((await setDay("ipasSigner", ipas, manilaDay(8), "Vessel delayed")).error).toBeNull()

        const { data } = await (await clientFor("finance"))
            .from("ipas_expected_arrivals").select("old_on, new_on, reason, changed_by").eq("ipas_id", ipas.id).order("changed_at")
        expect(data).toEqual([
            { old_on: null, new_on: manilaDay(5), reason: null, changed_by: ids.outsider },
            { old_on: manilaDay(5), new_on: manilaDay(8), reason: "Vessel delayed", changed_by: ids.ipasSigner },
        ])
        const lines = await eventsOf(ipas, "expected_arrival_set")
        expect(lines[1]).toMatchObject({ actor_id: ids.ipasSigner, detail: { from: manilaDay(5), to: manilaDay(8), reason: "Vessel delayed" } })

        const hidden = await (await clientFor("ordinary")).from("ipas_expected_arrivals").select("id").eq("ipas_id", ipas.id)
        expect(hidden.data).toEqual([])
    })
})

describe("skipping", () => {
    it("remembers today, writes one history line, and is refused once there is a day ahead", async () => {
        const ipas = await shipped()
        expect((await skip("outsider", ipas)).error).toBeNull()
        expect((await skip("outsider", ipas)).error).toBeNull()
        expect((await rowOf(ipas)).expected_skipped_on).toBe(manilaDay())
        expect(await eventsOf(ipas, "expected_arrival_skipped")).toHaveLength(1)

        await setDay("outsider", ipas, manilaDay(4))
        expect((await rowOf(ipas)).expected_skipped_on).toBeNull()
        expect((await skip("outsider", ipas)).error?.message).toContain("already has a date")
    })
})

describe("the daily notices, on Manila dates", () => {
    it("tells the Warehouse the day before and Purchasing once after the day, never twice", async () => {
        const ipas = await shipped()
        const day = manilaDay(10)
        await setDay("outsider", ipas, day)

        await daily(shift(day, -2))
        expect(await noticesOf(ipas, "IPAS_ARRIVAL_TOMORROW")).toEqual([])

        await daily(shift(day, -1))
        await daily(shift(day, -1))
        const before = await noticesOf(ipas, "IPAS_ARRIVAL_TOMORROW")
        expect(before.map((n) => n.recipient_id)).toEqual([ids.technical])
        expect(before[0].message).toContain("expected tomorrow")

        await daily(day)
        expect(await noticesOf(ipas, "IPAS_ARRIVAL_LATE")).toEqual([])

        await daily(shift(day, 1))
        await daily(shift(day, 1))
        await daily(shift(day, 2))
        const late = await noticesOf(ipas, "IPAS_ARRIVAL_LATE")
        expect(late.map((n) => n.recipient_id)).toEqual([ids.outsider])
    })

    it("tells the Warehouse at once when the day typed is tomorrow", async () => {
        const ipas = await shipped()
        await setDay("outsider", ipas, manilaDay(1))
        expect(await noticesOf(ipas, "IPAS_ARRIVAL_TOMORROW")).toHaveLength(1)
        await daily(manilaDay())
        expect(await noticesOf(ipas, "IPAS_ARRIVAL_TOMORROW")).toHaveLength(1)
    })

    it("a new date can be late once again", async () => {
        const ipas = await shipped()
        await setDay("outsider", ipas, manilaDay(3))
        await daily(manilaDay(4))
        await setDay("outsider", ipas, manilaDay(6), "Held at port")
        await daily(manilaDay(7))
        expect(await noticesOf(ipas, "IPAS_ARRIVAL_LATE")).toHaveLength(2)
    })

    it("says nothing about a delivered or cancelled order", async () => {
        const delivered = await shipped()
        const cancelled = await shipped()
        for (const ipas of [delivered, cancelled]) await setDay("outsider", ipas, manilaDay(3))
        await setStep(delivered, "delivered")
        const gone = await rpc("outsider", "ipas_cancel", { p_ipas_id: cancelled.id, p_reason: "Test" })
        expect(gone.error).toBeNull()
        await daily(manilaDay(2))
        await daily(manilaDay(5))
        for (const ipas of [delivered, cancelled]) {
            expect(await noticesOf(ipas, "IPAS_ARRIVAL_TOMORROW")).toEqual([])
            expect(await noticesOf(ipas, "IPAS_ARRIVAL_LATE")).toEqual([])
        }
    })

    it("cannot be run by a signed-in person, and is scheduled for the Manila morning", async () => {
        expect((await rpc("outsider", "ipas_arrivals_daily", {})).error).not.toBeNull()
        const { rows } = await sql().query("select schedule from cron.job where jobname = 'ipas-arrivals-daily'")
        expect(rows).toEqual([{ schedule: "17 22 * * *" }])
    })
})

describe("the Calendar", () => {
    it("shows readers the day with no amounts, moves with it and drops it on delivery", async () => {
        const ipas = await shipped()
        const first = manilaDay(20)
        const moved = manilaDay(25)
        await setDay("outsider", ipas, first)

        const [entry] = await calendar("finance", ipas, first, first)
        expect(entry).toMatchObject({ all_day: true, manila_date: first, title: `${ipas.number} · Arrival Supplier`, hours: null })
        expect(Object.keys(entry.details).sort()).toEqual(["number", "po_number", "supplier"])
        expect(await calendar("ordinary", ipas, first, first)).toEqual([])
        expect(await calendar("warehouse", ipas, first, first)).toEqual([])

        await setDay("outsider", ipas, moved, "Held at port")
        expect((await calendar("finance", ipas, first, moved)).map((r) => r.manila_date)).toEqual([moved])

        await setStep(ipas, "delivered")
        expect(await calendar("finance", ipas, first, moved)).toEqual([])
    })
})

describe("the SOR", () => {
    it("carries the expected day beside the IPAS, to the SOR's full readers only", async () => {
        const sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
        sorIds.push(sorId)
        const ipas = await shipped({ purpose: "project", sorIds: [sorId] })
        await setDay("outsider", ipas, manilaDay(12))
        const { data, error } = await rpc("dealOwner", "ipas_summaries_for_sor", { p_opportunity_id: sorId })
        expect(error).toBeNull()
        expect(data.map((r) => [r.ipas_id, r.expected_on])).toEqual([[ipas.id, manilaDay(12)]])
        expect((await rpc("ordinary", "ipas_summaries_for_sor", { p_opportunity_id: sorId })).data).toEqual([])

        await setStep(ipas, "delivered")
        const after = await rpc("dealOwner", "ipas_summaries_for_sor", { p_opportunity_id: sorId })
        expect(after.data[0].expected_on).toBeNull()
    })
})
