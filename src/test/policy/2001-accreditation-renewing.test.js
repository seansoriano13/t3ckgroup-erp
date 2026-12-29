/**
 * "Renewing" while new papers are checked (#2001, spec #1994): the state the IPAS badge, the Canvass
 * badge and the supplier page read, following an application from Expired through its renewal.
 *
 * `finance` reads IPAS and accreditations; `ordinary` raised the request and reads its Canvass only.
 * Applications, papers and history lines are seeded straight in: how they get there is tested in
 * 1549 and 1553.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeIpas } from "./support/ipas.js"
import { setPurchaser, invite, purgeAccreditations, PURCHASER } from "./support/accreditation.js"

const svc = () => serviceClient()
const SUPPLIER = 9_200_101
let ipasId
let requestId
let canvassId
let canvassSupplier
let app
let paper

const call = async (who, name, args) => {
    const { data, error } = await (await clientFor(who)).rpc(name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return data
}
const badge = () => call("finance", "accreditation_ipas_badge", { p_ipas_id: ipasId })
const onCanvass = (who) => call(who, "canvass_supplier_accreditation", { p_canvass_id: canvassId })
const stored = async () => (await svc().from("accreditations").select("status").eq("id", app).single()).data.status
const set = async (status) => {
    const { error } = await svc().from("accreditations").update({ status }).eq("id", app)
    if (error) throw new Error(error.message)
}
/** A history line as _accreditation_move writes it, on a Manila day. */
const moved = (from, to, day) =>
    sql().query(
        `insert into public.accreditation_events (accreditation_id, action, actor_kind, from_status, to_status, created_at)
         values ($1, 'status', 'system', $2, $3, $4)`,
        [app, from, to, `${day}T01:00:00+08:00`],
    )
const verdict = async (value) => {
    await sql().query("update public.accreditation_paper_files set verdict = $2 where paper_id = $1", [paper, value])
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
    app = (await invite({ odooId: SUPPLIER })).accreditation_id
    await svc().from("accreditations").update({ status: "expired", valid_until: "2026-01-31", certificate_number: `SA-TEST-${SUPPLIER}` }).eq("id", app)
    const { data: papers } = await svc().from("accreditation_papers").select("id").eq("accreditation_id", app).eq("staff_only", false).limit(1)
    paper = papers[0].id
    await sql().query(
        `insert into public.accreditation_paper_files (paper_id, path, file_name, mime_type, size_bytes)
         values ($1, $2, 'paper.pdf', 'application/pdf', 6)`,
        [paper, `${app}/2001-fixture.pdf`],
    )

    const { data: ipas, error } = await svc().from("ipas").insert({
        po_number: "P92001010",
        priority: "medium",
        source: "local",
        purpose: "inventory",
        state: "open",
        odoo_copy: { po: { name: "P92001010" }, lines: [], supplier: { id: SUPPLIER, name: "Harbor Trading" } },
    }).select("id").single()
    if (error) throw new Error(error.message)
    ipasId = ipas.id

    requestId = await call("ordinary", "purchase_request_open", { p_title: "[policy-tier] Harbor", p_items: [{ name: "Harbor line", quantity: 1, unit: "pc" }] })
    const added = await call(PURCHASER, "canvass_add_supplier", {
        p_request_id: requestId,
        p_supplier: { supplier_name: "[policy-tier] Harbor Trading", odoo_supplier_id: SUPPLIER },
        p_price: {},
    })
    canvassSupplier = added.supplier.id
    canvassId = added.supplier.canvass_id
})

afterAll(async () => {
    await svc().from("request_canvasses").delete().eq("request_id", requestId)
    await svc().from("purchase_request_items").delete().eq("request_id", requestId)
    await svc().from("purchase_request_messages").delete().eq("request_id", requestId)
    await svc().from("purchase_request_members").delete().eq("request_id", requestId)
    await svc().from("purchase_requests").delete().eq("id", requestId)
    await purgeIpas([ipasId])
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("the badge while a supplier renews", () => {
    it("says Expired when nothing was sent", async () => {
        const state = await badge()
        expect(state).toMatchObject({ state: "expired", renewing: false })
        expect(state).not.toHaveProperty("renewing_since")
    })

    it("says Renewing since the day the new papers were sent, and leaves the status alone", async () => {
        await set("under_review")
        await moved("expired", "under_review", "2026-12-05")
        expect(await badge()).toEqual({ state: "expired", renewing: true, renewing_since: "2026-12-05", valid_until: "2026-01-31", accreditation_id: app })
        expect(await stored()).toBe("under_review")
        await set("for_approval")
        expect(await badge()).toMatchObject({ renewing: true, renewing_since: "2026-12-05" })
    })

    it("goes back to Expired once a new paper is Declined, sent back or not", async () => {
        await set("under_review")
        await verdict("needs_fix")
        expect(await badge()).toMatchObject({ state: "expired", renewing: false })
        await set("returned")
        expect(await badge()).toMatchObject({ state: "expired", renewing: false })
    })

    it("says Renewing from the later day when they are sent again", async () => {
        await verdict(null)
        await set("submitted")
        await moved("returned", "submitted", "2026-12-12")
        expect(await badge()).toMatchObject({ renewing: true, renewing_since: "2026-12-12" })
    })

    it("goes back to Expired when the renewal is Rejected", async () => {
        await set("rejected")
        expect(await badge()).toMatchObject({ state: "expired", renewing: false })
        await set("submitted")
    })

    it("is the same on the Canvass and the supplier page", async () => {
        const expected = { state: "expired", renewing: true, renewing_since: "2026-12-12", valid_until: "2026-01-31" }
        expect(await onCanvass("finance")).toEqual([])
        expect(await onCanvass(PURCHASER)).toEqual([{ supplier_id: canvassSupplier, accreditation: expected }])
        expect((await call(PURCHASER, "supplier_page_header", { p_supplier: SUPPLIER })).accreditation).toEqual(expected)
    })

    it("says nothing to who may not read the Canvass, or has left", async () => {
        expect(await onCanvass("ordinary")).toEqual([])
        expect((await onCanvass(PURCHASER)).length).toBe(1)
        const left = (value) => svc().from("employees").update({ is_deleted: value }).eq("id", ids[PURCHASER])
        await left(true)
        try {
            expect(await onCanvass(PURCHASER)).toEqual([])
        } finally {
            await left(false)
        }
    })

    it("says nothing to a Canvass reader who reads neither IPAS nor Accreditation, or to a visitor", async () => {
        expect(await onCanvass("ordinary")).toEqual([])
        const { error } = await anonymousClient().rpc("canvass_supplier_accreditation", { p_canvass_id: canvassId })
        expect(error?.code).toBe("42501")
    })
})
