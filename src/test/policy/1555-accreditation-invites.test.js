/**
 * Managing Accreditation Invites (#1555): who may cancel, resend and batch invite, what a cancelled
 * link still gets (nothing), and that no path makes a duplicate. Also the 7-day limit on waiting
 * emails. The service role reads the outbox and stands in for the sender.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeIpas, raiseIpas } from "./support/ipas.js"
import {
    PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, ticket, trackInvitesForOdoo, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const RUN = Date.now() % 1_000_000
const SUPPLIER_A = { id: 7_000_000 + RUN, name: "[policy-tier] Bay Hardware" }
const SUPPLIER_B = { id: 8_000_000 + RUN, name: "[policy-tier] Cove Supplies" }
const madeIpas = []
let seq = 0

async function raiseWith(supplier) {
    const po = `P${RUN}${++seq}`
    const { data, error } = await raiseIpas(ids[PURCHASER], {
        p_po_number: po, p_priority: "high", p_source: "local", p_purpose: "inventory", p_sor_ids: [], p_remarks: null,
        p_odoo_copy: {
            po: { id: RUN * 10 + seq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: supplier.id, name: supplier.name, contact: null },
            lines: [], receipts: { status: "pending", done: 0, total: 1 }, bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`Raising: ${error.message}`)
    madeIpas.push(data.id)
}

const read = async (table, column, value) => {
    const { data, error } = await svc().from(table).select("*").eq(column, value).order("created_at")
    if (error) throw new Error(error.message)
    return data
}
const outbox = (accreditationId) => read("accreditation_emails", "accreditation_id", accreditationId)
const history = async (accreditationId) =>
    (await read("accreditation_events", "accreditation_id", accreditationId)).map((e) => [e.action, e.actor_id])
const invitesFor = (supplier) => read("accreditation_invites", "odoo_supplier_id", supplier.id)
const settleAll = async (accreditationId) =>
    svc().from("accreditation_emails").update({ status: "sent" }).eq("accreditation_id", accreditationId)

const rpc = async (who, fn, args) => (await clientFor(who)).rpc(fn, args)
const candidates = async () => {
    const { data, error } = await rpc(PURCHASER, "accreditation_invite_batch_candidates")
    if (error) throw new Error(error.message)
    return data
}
const batch = async (who, rows) => {
    const result = await rpc(who, "accreditation_invite_batch", {
        p_invites: rows.map((r) => ({ odoo_supplier_id: r.id, email: "hello@harbor.policy.fixture", kind: "supplier" })),
    })
    for (const row of rows) trackInvitesForOdoo(row.id)
    return result
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
    await raiseWith(SUPPLIER_A)
    await raiseWith(SUPPLIER_A)
    await raiseWith(SUPPLIER_B)
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeAccreditations()
    await purgeIpas(madeIpas)
    await setPurchaser(false)
})

describe("who may manage invites", () => {
    it("refuses everyone but Purchasing and Super Admin", async () => {
        const app = await invite({ company: "[policy-tier] Manage refused" })
        const calls = [
            ["accreditation_invite_cancel", { p_invite_id: app.invite_id }],
            ["accreditation_invite_resend", { p_invite_id: app.invite_id }],
            ["accreditation_invite_batch_candidates", {}],
            ["accreditation_invite_batch", { p_invites: [] }],
        ]
        const clients = [anonymousClient(), await clientFor("finance"), await clientFor("ordinary"), await clientFor("outsider")]
        for (const client of clients) {
            for (const [fn, args] of calls) expect((await client.rpc(fn, args)).error, fn).not.toBeNull()
        }
        expect((await openAsSupplier(app.token)).ok).toBe(true)
        expect(await outbox(app.accreditation_id)).toHaveLength(1)
    })

    it("lets a Super Admin cancel", async () => {
        const app = await invite({ company: "[policy-tier] Manage admin" })
        const { data, error } = await rpc("superAdmin", "accreditation_invite_cancel", { p_invite_id: app.invite_id })
        expect(error).toBeNull()
        expect(data.ok).toBe(true)
    })
})

describe("cancelling", () => {
    it("stops the link, its uploads and its queued email, and writes one history line", async () => {
        const app = await invite({ company: "[policy-tier] Manage cancel" })
        const { papers } = await openAsSupplier(app.token)
        const cancel = () => rpc(PURCHASER, "accreditation_invite_cancel", { p_invite_id: app.invite_id })
        expect((await cancel()).data).toEqual({ ok: true })
        expect((await cancel()).data).toEqual({ ok: false, reason: "already_cancelled" })

        const anon = anonymousClient()
        expect(await openAsSupplier(app.token)).toEqual({ ok: false, reason: "not_found" })
        for (const [fn, args] of [
            ["accreditation_supplier_save", { p_token: app.token, p_details: { address: "1 Pier Road" } }],
            ["accreditation_supplier_submit", { p_token: app.token }],
        ]) {
            expect((await anon.rpc(fn, args)).data).toEqual({ ok: false, reason: "not_found" })
        }
        expect(await ticket(app.token, "upload", papers[0].id)).toEqual({ ok: false, reason: "not_found" })
        expect((await rpc(PURCHASER, "accreditation_invite_token", { p_invite_id: app.invite_id })).data).toBeNull()
        expect((await outbox(app.accreditation_id)).map((r) => r.status)).toEqual(["cancelled"])
        expect(await history(app.accreditation_id)).toEqual([["invited", ids[PURCHASER]], ["cancelled", ids[PURCHASER]]])
        const [row] = await read("accreditation_invites", "id", app.invite_id)
        expect(row.cancelled_by).toBe(ids[PURCHASER])
    })
})

describe("resending", () => {
    const resend = (app) => rpc(PURCHASER, "accreditation_invite_resend", { p_invite_id: app.invite_id })

    it("queues the invite again with the same link, once for a double click", async () => {
        const app = await invite({ company: "[policy-tier] Manage resend" })
        await settleAll(app.accreditation_id)
        await svc().from("accreditation_emails").update({ created_at: new Date(Date.now() - 3_600_000).toISOString() }).eq("accreditation_id", app.accreditation_id)
        const answers = await Promise.all([resend(app), resend(app)])
        expect(answers.map((a) => a.data.ok).sort()).toEqual([false, true])
        expect((await outbox(app.accreditation_id)).map((r) => [r.kind, r.status])).toEqual([["invite", "sent"], ["invite", "queued"]])
        expect((await rpc(PURCHASER, "accreditation_invite_token", { p_invite_id: app.invite_id })).data).toBe(app.token)
        expect((await history(app.accreditation_id)).map(([action]) => action)).toEqual(["invited", "resent"])
    })

    it("refuses a cancelled invite", async () => {
        const app = await invite({ company: "[policy-tier] Manage resend cancelled" })
        await rpc(PURCHASER, "accreditation_invite_cancel", { p_invite_id: app.invite_id })
        expect((await resend(app)).data).toEqual({ ok: false, reason: "cancelled" })
        expect(await outbox(app.accreditation_id)).toHaveLength(1)
    })
})

describe("batch invite", () => {
    it("lists each uninvited IPAS supplier once and invites it once, even twice at once", async () => {
        const mine = async () => (await candidates()).filter((c) => [SUPPLIER_A.id, SUPPLIER_B.id].includes(c.odoo_supplier_id))
        expect(await mine()).toEqual([
            { odoo_supplier_id: SUPPLIER_A.id, name: SUPPLIER_A.name },
            { odoo_supplier_id: SUPPLIER_B.id, name: SUPPLIER_B.name },
        ])
        const [first, second] = await Promise.all([batch(PURCHASER, [SUPPLIER_A]), batch("superAdmin", [SUPPLIER_A])])
        expect([first.data.invited, second.data.invited].sort()).toEqual([0, 1])
        const again = await batch(PURCHASER, [SUPPLIER_A])
        expect(again.data).toEqual({ invited: 0, skipped: [SUPPLIER_A.name] })
        expect(await invitesFor(SUPPLIER_A)).toHaveLength(1)
        expect((await mine()).map((c) => c.odoo_supplier_id)).toEqual([SUPPLIER_B.id])
    })

    it("offers a supplier again after its invite is cancelled", async () => {
        const [row] = await invitesFor(SUPPLIER_A)
        await rpc(PURCHASER, "accreditation_invite_cancel", { p_invite_id: row.id })
        expect((await candidates()).map((c) => c.odoo_supplier_id)).toContain(SUPPLIER_A.id)
    })
})

describe("an email that waited too long", () => {
    it("is skipped, never sent, while a resend queues a fresh one", async () => {
        const app = await invite({ company: "[policy-tier] Manage stale mail" })
        const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000).toISOString()
        await svc().from("accreditation_emails").update({ created_at: eightDaysAgo }).eq("accreditation_id", app.accreditation_id)
        expect((await rpc(PURCHASER, "accreditation_invite_resend", { p_invite_id: app.invite_id })).data).toEqual({ ok: true })
        const [stale, fresh] = await outbox(app.accreditation_id)

        const { data, error } = await svc().rpc("accreditation_email_claim", { p_limit: 1000 })
        expect(error).toBeNull()
        const claimed = data.map((r) => r.id)
        expect(claimed).toContain(fresh.id)
        expect(claimed).not.toContain(stale.id)
        expect((await outbox(app.accreditation_id))[0]).toMatchObject({ status: "skipped", sent_at: null })
    })
})
