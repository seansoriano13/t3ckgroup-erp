/**
 * The accreditation badge on the IPAS header (#1552): who gets an answer, which application decides
 * it, and that the answer never hands an application to someone who cannot read it.
 * 20270129160000_1552_accreditation_ipas_badge.sql
 *
 * `finance` reads IPAS and accreditations; `ipasSigner`, put on an IPAS sign-off list, reads IPAS
 * only; `ordinary` reads neither.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeIpas } from "./support/ipas.js"
import { setPurchaser, invite, purgeAccreditations } from "./support/accreditation.js"

const svc = () => serviceClient()
const madeIpas = []
let supplierSeq = 0
/** An Odoo supplier id no other test uses. */
const nextSupplier = () => 990000 + (supplierSeq += 1)

async function ipasFor(supplierId) {
    const po = `P8${String(Date.now()).slice(-5)}${madeIpas.length}`
    const { data, error } = await svc().from("ipas").insert({
        po_number: po,
        priority: "medium",
        source: "local",
        purpose: "inventory",
        state: "open",
        odoo_copy: { po: { name: po }, lines: [], ...(supplierId ? { supplier: { id: supplierId, name: "Harbor Trading" } } : {}) },
    }).select("id").single()
    if (error) throw new Error(`Seeding an IPAS: ${error.message}`)
    madeIpas.push(data.id)
    return data.id
}

/** An application of this supplier, seeded straight into the state the badge reads. */
async function application(supplierId, status, validUntil = null) {
    const { accreditation_id: id, invite_id } = await invite({ odooId: supplierId })
    const { error } = await svc().from("accreditations").update({ status, valid_until: validUntil }).eq("id", id)
    if (error) throw new Error(`Seeding an application: ${error.message}`)
    return { id, invite_id }
}

const cancel = async (inviteId) => {
    const { error } = await svc().from("accreditation_invites").update({ cancelled_at: new Date().toISOString() }).eq("id", inviteId)
    if (error) throw new Error(error.message)
}

async function badge(who, ipasId) {
    const { data, error } = await (await clientFor(who)).rpc("accreditation_ipas_badge", { p_ipas_id: ipasId })
    if (error) throw new Error(error.message)
    return data
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
    const { error } = await svc().from("ipas_signer_lists").insert({ list_key: "s1_approved", employee_id: ids.ipasSigner })
    if (error) throw error
})

afterAll(async () => {
    await svc().from("ipas_signer_lists").delete().eq("employee_id", ids.ipasSigner)
    await purgeIpas(madeIpas)
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("which application decides the badge", () => {
    it("says Not accredited for a supplier with no application", async () => {
        const ipas = await ipasFor(nextSupplier())
        expect(await badge("finance", ipas)).toEqual({ state: "not_accredited", valid_until: null, renewing: false, accreditation_id: null })
    })

    it("says Not accredited while the application is still under review", async () => {
        const supplier = nextSupplier()
        await application(supplier, "under_review")
        expect(await badge("finance", await ipasFor(supplier))).toMatchObject({ state: "not_accredited", accreditation_id: null })
    })

    it("says Expired, renewing, while a renewal of an approved one is checked, and Expired once Rejected", async () => {
        const supplier = nextSupplier()
        const ipas = await ipasFor(supplier)
        const renewal = await application(supplier, "under_review", "2026-01-31")
        const number = `SA-TEST-${supplier}`
        await svc().from("accreditations").update({ certificate_number: number }).eq("id", renewal.id)
        expect(await badge("finance", ipas)).toEqual({ state: "expired", renewing: true, valid_until: "2026-01-31", accreditation_id: renewal.id })

        await svc().from("accreditations").update({ status: "rejected" }).eq("id", renewal.id)
        // #2001: declining the new papers takes a once-approved supplier back to Expired.
        expect(await badge("finance", ipas)).toMatchObject({ state: "expired", renewing: false, accreditation_id: renewal.id })
    })

    it("puts Approved before Expired, and Expired before the rest", async () => {
        const supplier = nextSupplier()
        const ipas = await ipasFor(supplier)
        await application(supplier, "rejected")
        const expired = await application(supplier, "expired", "2026-01-31")
        expect(await badge("finance", ipas)).toEqual({ state: "expired", valid_until: "2026-01-31", renewing: false, accreditation_id: expired.id })

        const approved = await application(supplier, "approved", "2027-06-30")
        expect(await badge("finance", ipas)).toEqual({ state: "accredited", valid_until: "2027-06-30", renewing: false, accreditation_id: approved.id })
    })

    it("ignores an Approved application whose invite was cancelled", async () => {
        const supplier = nextSupplier()
        const approved = await application(supplier, "approved", "2027-06-30")
        await cancel(approved.invite_id)
        expect(await badge("finance", await ipasFor(supplier))).toEqual({ state: "not_accredited", valid_until: null, renewing: false, accreditation_id: null })
    })
})

describe("who gets an answer", () => {
    let ipas, approved

    beforeAll(async () => {
        const supplier = nextSupplier()
        approved = await application(supplier, "approved", "2027-06-30")
        ipas = await ipasFor(supplier)
    })

    it("gives an IPAS reader without accreditation access the state and date, and no record", async () => {
        expect(await badge("ipasSigner", ipas)).toEqual({ state: "accredited", valid_until: "2027-06-30", renewing: false, accreditation_id: null })
        const { data } = await (await clientFor("ipasSigner")).from("accreditations").select("id").eq("id", approved.id)
        expect(data).toEqual([])
    })

    it("gives someone who cannot read the IPAS nothing", async () => {
        expect(await badge("ordinary", ipas)).toBeNull()
    })

    it("gives no badge for an IPAS with no Odoo supplier, or one that does not exist", async () => {
        expect(await badge("finance", await ipasFor(null))).toBeNull()
        expect(await badge("finance", "00000000-0000-0000-0000-000000000000")).toBeNull()
    })

    it("cannot be called without signing in", async () => {
        const { data, error } = await anonymousClient().rpc("accreditation_ipas_badge", { p_ipas_id: ipas })
        expect(data).toBeNull()
        expect(error?.code).toBe("42501")
    })
})
