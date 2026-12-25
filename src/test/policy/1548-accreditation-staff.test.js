/**
 * Supplier Accreditation, the staff side (#1548): who invites, who reads, who opens which group's
 * files, and which status moves the database allows.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import {
    BUCKET, PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
let app
const paths = {}

const canOpen = async (who, path) => {
    const { data, error } = await (await clientFor(who)).storage.from(BUCKET).createSignedUrl(path, 60)
    return !error && Boolean(data?.signedUrl)
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
    await resetAccreditationLimiter()
    app = await invite()
    const { papers } = await openAsSupplier(app.token)
    for (const group of [1, 2, 3]) {
        paths[group] = await sendPaper(app.token, papers.find((p) => p.group_no === group).id)
    }
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("who opens which group", () => {
    it.each([
        [PURCHASER, [true, false, true]],
        ["finance", [true, true, true]],
        ["superAdmin", [true, true, true]],
        ["ordinary", [false, false, false]],
        ["hr", [false, false, false]],
    ])("%s", async (who, expected) => {
        expect([await canOpen(who, paths[1]), await canOpen(who, paths[2]), await canOpen(who, paths[3])]).toEqual(expected)
    })

    it("hides group 2 file rows and bank details from Purchasing", async () => {
        await svc().from("accreditation_bank_details").upsert({ accreditation_id: app.accreditation_id, details: { bank_name: "Fixture Bank" } })
        const read = async (who) => {
            const client = await clientFor(who)
            const bank = await client.from("accreditation_bank_details").select("details").eq("accreditation_id", app.accreditation_id)
            const files = await client.from("accreditation_paper_files").select("path").in("path", Object.values(paths))
            return [bank.data.length, files.data.length]
        }
        expect(await read(PURCHASER)).toEqual([0, 2])
        expect(await read("finance")).toEqual([1, 3])
    })

    it("lets no staff client write, upload or delete", async () => {
        const finance = await clientFor("finance")
        await finance.from("accreditations").update({ status: "approved" }).eq("id", app.accreditation_id)
        const { data } = await finance.from("accreditations").select("status").eq("id", app.accreditation_id).single()
        expect(data.status).toBe("draft")
        const insert = await (await clientFor("superAdmin")).from("accreditation_invites").insert({ company_name: "x", email: "x@y.z" })
        expect(insert.error).not.toBeNull()
        const upload = await finance.storage.from(BUCKET).upload(`${app.accreditation_id}/x.pdf`, new Uint8Array([1]), { contentType: "application/pdf" })
        expect(upload.error).not.toBeNull()
        await finance.storage.from(BUCKET).remove([paths[1]])
        expect(await canOpen("finance", paths[1])).toBe(true)
    })

    it("gives the invite token to no table read", async () => {
        for (const who of [PURCHASER, "superAdmin"]) {
            const { data } = await (await clientFor(who)).from("accreditation_invite_tokens").select("token")
            expect(data ?? []).toHaveLength(0)
        }
    })
})

describe("who reads and invites", () => {
    it("shows nothing to staff without Purchasing or Finance access", async () => {
        for (const who of ["ordinary", "head", "hr"]) {
            const client = await clientFor(who)
            for (const table of ["accreditations", "accreditation_invites", "accreditation_papers", "accreditation_events", "accreditation_document_types"]) {
                const { data } = await client.from(table).select("*")
                expect(data ?? [], `${who} ${table}`).toHaveLength(0)
            }
        }
    })

    it("lets only Purchasing and Super Admins invite and copy the link", async () => {
        const args = { p_kind: "supplier", p_company_name: "[policy-tier] Nope", p_email: "a@b.co" }
        for (const who of ["finance", "ordinary"]) {
            const client = await clientFor(who)
            expect((await client.rpc("accreditation_invite_create", args)).error?.code).toBe("42501")
            expect((await client.rpc("accreditation_invite_token", { p_invite_id: app.invite_id })).data).toBeNull()
        }
        const copy = await (await clientFor(PURCHASER)).rpc("accreditation_invite_token", { p_invite_id: app.invite_id })
        expect(copy.data).toBe(app.token)
        expect(app.token).toMatch(/^[0-9a-f]{64}$/)
    })

    it("does not offer the Dealer kind yet", async () => {
        const client = await clientFor(PURCHASER)
        const { error } = await client.rpc("accreditation_invite_create", { p_kind: "dealer", p_company_name: "x", p_email: "a@b.co" })
        expect(error?.code).toBe("22023")
    })

    it("tells each caller what it may do", async () => {
        const access = async (who) => (await (await clientFor(who)).rpc("accreditation_my_access")).data
        expect(await access(PURCHASER)).toEqual({ invite: true, open: [1, 3], review: [1, 3] })
        expect(await access("finance")).toEqual({ invite: false, open: [1, 2, 3], review: [2] })
        expect(await access("ordinary")).toEqual({ invite: false, open: [], review: [] })
    })
})

describe("status moves", () => {
    // No client may call the move function; later tickets' functions do, so the table of moves is
    // checked here through the service role.
    const move = (id, to) => svc().rpc("_accreditation_move", { p_id: id, p_to: to, p_actor: ids.superAdmin })

    it("follows the allowed order and refuses the rest", async () => {
        const { accreditation_id: id } = await invite({ company: "[policy-tier] Moves" })
        for (const wrong of ["approved", "under_review", "for_approval", "rejected", "expired", "draft"]) {
            expect((await move(id, wrong)).error?.code, `draft to ${wrong}`).toBe("AC409")
        }
        for (const to of ["submitted", "under_review", "returned", "submitted", "under_review", "for_approval", "approved", "expired", "under_review", "rejected"]) {
            expect((await move(id, to)).error, `to ${to}`).toBeNull()
        }
        expect((await move(id, "submitted")).error?.code).toBe("AC409")
        const { data } = await (await clientFor("finance")).from("accreditation_events").select("to_status, actor_kind").eq("accreditation_id", id).eq("action", "status")
        expect(data).toHaveLength(10)
        expect(data.every((e) => e.actor_kind === "staff")).toBe(true)
    })

    it("is not callable by a signed-in employee", async () => {
        const { error } = await (await clientFor("superAdmin")).rpc("_accreditation_move", { p_id: app.accreditation_id, p_to: "submitted", p_actor: null })
        expect(error).not.toBeNull()
    })
})
