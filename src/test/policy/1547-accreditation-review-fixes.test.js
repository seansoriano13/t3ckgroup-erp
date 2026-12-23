/**
 * Supplier Accreditation, review fixes (spec #1547): linking a supplier to Odoo later, the limits of
 * the supplier link, and the uploads nobody recorded.
 * 20270126190000_1547_accreditation_odoo_link_renewal_badge.sql and
 * 20270126191000_1547_accreditation_limits_upload_tickets.sql
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import {
    PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, ticket, putObject, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const link = async (who, inviteId, id = 4711) =>
    (await clientFor(who)).rpc("accreditation_set_odoo_supplier", { p_invite_id: inviteId, p_odoo_supplier_id: id, p_supplier_name: "Harbor Odoo" })
const age = async (path, hours) => {
    const { error } = await svc().from("accreditation_upload_tickets")
        .update({ created_at: new Date(Date.now() - hours * 3600000).toISOString() }).eq("path", path)
    if (error) throw new Error(error.message)
}
const orphans = async () => (await svc().rpc("accreditation_cleanup_orphans_due", { p_limit: 500 })).data.map((r) => r.path)
const orphanDue = async (path) => (await svc().rpc("accreditation_cleanup_orphan_is_due", { p_path: path })).data

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("linking a supplier to Odoo later", () => {
    it("is Purchasing's or a Super Admin's, is logged, and the batch list and badge read it", async () => {
        const { invite_id: inviteId, accreditation_id: id } = await invite()
        for (const who of ["finance", "ordinary"]) expect((await link(who, inviteId)).error?.code).toBe("42501")
        expect((await anonymousClient().rpc("accreditation_set_odoo_supplier", { p_invite_id: inviteId, p_odoo_supplier_id: 1, p_supplier_name: "x" })).error).not.toBeNull()

        expect((await link(PURCHASER, inviteId)).data).toEqual({ ok: true })
        expect((await link("superAdmin", inviteId, 4712)).data).toEqual({ ok: true })
        const { data: row } = await svc().from("accreditation_invites").select("odoo_supplier_id").eq("id", inviteId).single()
        expect(row.odoo_supplier_id).toBe(4712)
        const { data: lines } = await (await clientFor(PURCHASER)).from("accreditation_events")
            .select("note").eq("accreditation_id", id).eq("action", "odoo").order("created_at")
        expect(lines.map((l) => l.note)).toEqual(["Linked to the Odoo supplier Harbor Odoo", "Odoo supplier changed to Harbor Odoo"])
    })

    it("is refused on a cancelled invite", async () => {
        const { invite_id: inviteId } = await invite()
        await svc().from("accreditation_invites").update({ cancelled_at: new Date().toISOString() }).eq("id", inviteId)
        expect((await link(PURCHASER, inviteId)).data).toEqual({ ok: false, reason: "cancelled" })
    })
})

describe("the limit of one application", () => {
    it("is its own, whatever other applications from the same address do", async () => {
        const a = await invite()
        const b = await invite()
        await openAsSupplier(a.token)
        await svc().from("accreditation_rate_limits").update({ request_count: 120 }).eq("ip_address", `app:${a.accreditation_id}`)
        expect(await openAsSupplier(a.token)).toEqual({ ok: false, reason: "rate_limited" })
        expect((await openAsSupplier(b.token)).ok).toBe(true)
    })
})

describe("upload tickets", () => {
    const slot = async () => {
        const { token, accreditation_id: id } = await invite()
        const paper = (await openAsSupplier(token)).papers[0]
        return { token, id, paper, path: (await ticket(token, "upload", paper.id)).path }
    }

    it("are recorded and limited while unused", async () => {
        const { token, id, paper, path } = await slot()
        const { data } = await svc().from("accreditation_upload_tickets").select("accreditation_id").eq("path", path)
        expect(data).toEqual([{ accreditation_id: id }])
        const more = Array.from({ length: 39 }, (_, i) => ({ path: `${id}/extra-${i}.pdf`, accreditation_id: id }))
        expect((await svc().from("accreditation_upload_tickets").insert(more)).error).toBeNull()
        expect(await ticket(token, "upload", paper.id)).toEqual({ ok: false, reason: "too_many_uploads" })
    })

    it("are due for deleting only after 48 hours, and never once a paper has the path", async () => {
        const unused = await slot()
        const used = await invite()
        const paper = (await openAsSupplier(used.token)).papers[0]
        const recorded = await sendPaper(used.token, paper.id)
        await age(unused.path, 47)
        expect(await orphanDue(unused.path)).toBe(false)
        await age(unused.path, 49)
        await age(recorded, 49)
        expect(await orphans()).toContain(unused.path)
        expect(await orphans()).not.toContain(recorded)
        expect(await orphanDue(recorded)).toBe(false)

        expect((await svc().rpc("accreditation_cleanup_orphan_removed", { p_path: unused.path })).data).toBe(true)
        expect(await orphans()).not.toContain(unused.path)
    })

    it("cannot record an upload old enough to be deleted", async () => {
        const { token, paper, path } = await slot()
        await putObject(path)
        await age(path, 49)
        const { data } = await anonymousClient().rpc("accreditation_supplier_add_file", {
            p_token: token, p_paper_id: paper.id, p_path: path, p_file_name: "late.pdf",
        })
        expect(data).toEqual({ ok: false, reason: "bad_file" })
    })

    it("are reached by no client", async () => {
        for (const client of [anonymousClient(), await clientFor("superAdmin")]) {
            expect((await client.from("accreditation_upload_tickets").select("*")).data ?? []).toHaveLength(0)
            expect((await client.rpc("accreditation_cleanup_orphans_due", { p_limit: 1 })).error).not.toBeNull()
            expect((await client.rpc("accreditation_cleanup_orphan_removed", { p_path: "x" })).error).not.toBeNull()
        }
    })
})
