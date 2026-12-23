/**
 * Supplier Accreditation emails (#1551): what the database queues for each change, who can see the
 * outbox, and how the sender claims and settles a row. The sender itself is never called: the
 * service role stands in for it on the two database functions it uses, and reads the outbox,
 * which no signed-in client can.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import {
    PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const TO = "hello@harbor.policy.fixture"

const outbox = async (accreditationId) => {
    const { data, error } = await svc().from("accreditation_emails").select("*").eq("accreditation_id", accreditationId).order("created_at")
    if (error) throw new Error(error.message)
    return data
}
const move = async (id, to, note = null) => {
    const { error } = await svc().rpc("_accreditation_move", { p_id: id, p_to: to, p_actor: ids.superAdmin, p_note: note })
    if (error) throw new Error(`Moving to ${to}: ${error.message}`)
}
/** Claims everything due, and returns this application's share of it. */
const claim = async (accreditationId) => {
    const mine = (await outbox(accreditationId)).map((row) => row.id)
    const { data, error } = await svc().rpc("accreditation_email_claim", { p_limit: 1000 })
    if (error) throw new Error(error.message)
    return data.filter((row) => mine.includes(row.id))
}
const done = async (row, sentTo, failure = null) => {
    const { error } = await svc().rpc("accreditation_email_done", {
        p_id: row.id, p_attempt: row.attempts, p_sent_to: sentTo, p_error: failure,
    })
    if (error) throw new Error(error.message)
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("what each change queues", () => {
    it("queues the invite once, to the invited address", async () => {
        const app = await invite({ company: "[policy-tier] Mail invite" })
        const rows = await outbox(app.accreditation_id)
        expect(rows.map((r) => [r.kind, r.to_email, r.status, r.detail])).toEqual([["invite", TO, "queued", null]])
    })

    it("queues Submitted once when the supplier submits", async () => {
        const app = await invite({ company: "[policy-tier] Mail submit" })
        const { papers } = await openAsSupplier(app.token)
        for (const paper of papers.filter((p) => p.required)) await sendPaper(app.token, paper.id)
        await resetAccreditationLimiter()
        const { data } = await anonymousClient().rpc("accreditation_supplier_submit", { p_token: app.token })
        expect(data.ok).toBe(true)
        expect((await outbox(app.accreditation_id)).map((r) => r.kind)).toEqual(["invite", "submitted"])
    })

    it("queues one row for Returned, Approved, Rejected and Expired, and none for the other moves", async () => {
        const approved = await invite({ company: "[policy-tier] Mail approve" })
        await move(approved.accreditation_id, "submitted")
        await move(approved.accreditation_id, "under_review")
        await move(approved.accreditation_id, "returned", "Mayor's Permit: blurry")
        await move(approved.accreditation_id, "submitted")
        await move(approved.accreditation_id, "under_review")
        await move(approved.accreditation_id, "for_approval")
        await move(approved.accreditation_id, "approved", "Internal remark")
        await move(approved.accreditation_id, "expired")
        expect((await outbox(approved.accreditation_id)).map((r) => [r.kind, r.to_email, r.detail])).toEqual([
            ["invite", TO, null],
            ["submitted", TO, null],
            ["returned", TO, "Mayor's Permit: blurry"],
            ["submitted", TO, null],
            ["approved", TO, null],
            ["expired", TO, "No paper. Open your link and press Send for renewal."],
        ])

        const rejected = await invite({ company: "[policy-tier] Mail reject" })
        await move(rejected.accreditation_id, "submitted")
        await move(rejected.accreditation_id, "under_review")
        await move(rejected.accreditation_id, "rejected", "Not a registered business")
        expect((await outbox(rejected.accreditation_id)).map((r) => [r.kind, r.detail])).toEqual([
            ["invite", null],
            ["submitted", null],
            ["rejected", "Not a registered business"],
        ])
    })
})

describe("who sees the outbox", () => {
    it("gives no client the rows, the claim or the settle function", async () => {
        const app = await invite({ company: "[policy-tier] Mail private" })
        const [row] = await outbox(app.accreditation_id)
        const clients = [anonymousClient(), await clientFor(PURCHASER), await clientFor("superAdmin")]
        for (const client of clients) {
            expect((await client.from("accreditation_emails").select("*")).data ?? []).toHaveLength(0)
            const insert = await client.from("accreditation_emails")
                .insert({ accreditation_id: app.accreditation_id, kind: "invite", dedupe_key: "x", to_email: "x@y.z" })
            expect(insert.error).not.toBeNull()
            expect((await client.rpc("accreditation_email_claim", { p_limit: 1 })).error).not.toBeNull()
            expect((await client.rpc("accreditation_email_done", { p_id: row.id, p_attempt: 0, p_sent_to: "a@b.co", p_error: null })).error).not.toBeNull()
        }
        expect((await outbox(app.accreditation_id))[0].status).toBe("queued")
    })
})

describe("claiming and settling", () => {
    it("hands a row to one run only, with the link's token, and records it sent", async () => {
        const app = await invite({ company: "[policy-tier] Mail claim" })
        const [first, second] = await Promise.all([claim(app.accreditation_id), claim(app.accreditation_id)])
        const taken = [...first, ...second]
        expect(taken).toHaveLength(1)
        expect(taken[0]).toMatchObject({ kind: "invite", to_email: TO, token: app.token, company_name: "[policy-tier] Mail claim", attempts: 1 })
        await done(taken[0], TO)
        expect((await outbox(app.accreditation_id))[0]).toMatchObject({ status: "sent", sent_to: TO, last_error: null })
        expect(await claim(app.accreditation_id)).toHaveLength(0)
    })

    it("tries a failure again later, and stops after five tries", async () => {
        const app = await invite({ company: "[policy-tier] Mail retry" })
        for (let attempt = 1; attempt <= 5; attempt++) {
            const [row] = await claim(app.accreditation_id)
            expect(row.attempts).toBe(attempt)
            await done(row, null, "refused")
            expect(await claim(app.accreditation_id), "not before its wait is over").toHaveLength(0)
            await svc().from("accreditation_emails").update({ next_attempt_at: new Date().toISOString() }).eq("id", row.id)
        }
        expect((await outbox(app.accreditation_id))[0]).toMatchObject({ status: "failed", attempts: 5, last_error: "refused" })
        expect(await claim(app.accreditation_id)).toHaveLength(0)
    })

    it("takes up a row a run left behind, and ignores that run's late answer", async () => {
        const app = await invite({ company: "[policy-tier] Mail stale" })
        const [lost] = await claim(app.accreditation_id)
        await svc().from("accreditation_emails")
            .update({ claimed_at: new Date(Date.now() - 20 * 60 * 1000).toISOString() }).eq("id", lost.id)
        const [again] = await claim(app.accreditation_id)
        expect(again.attempts).toBe(2)
        await done(lost, null, "late")
        expect((await outbox(app.accreditation_id))[0]).toMatchObject({ status: "sending", last_error: null })
    })

    it("sends nothing for a cancelled invite", async () => {
        const app = await invite({ company: "[policy-tier] Mail cancelled" })
        await svc().from("accreditation_invites").update({ cancelled_at: new Date().toISOString() }).eq("id", app.invite_id)
        expect(await claim(app.accreditation_id)).toHaveLength(0)
        expect((await outbox(app.accreditation_id))[0].status).toBe("cancelled")
    })
})
