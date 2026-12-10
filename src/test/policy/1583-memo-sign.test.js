/**
 * Sign a Memo with your e-signature (#1583, spec #1580): the database rules.
 *
 * sign_memo() signs the caller's own "to sign" row for the Memo's current Version, once, with a copy of their
 * saved signature path. A signed row never changes and is never deleted. Memo signature files are read only by
 * the signer, HR and Super Admin (the existing signatures read rule; no new rule).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const CAST_IDS = () => CAST_KEYS.map((k) => ids[k])
const posted = []
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const uploaded = []

const post = async (over = {}) => {
    const { data, error } = await (await clientFor("hr")).rpc("post_memo", {
        p_subject: `${MARKER} subject`,
        p_body: `${MARKER} body`,
        p_audience_all: false,
        p_departments: ["SALES"],
        p_pinned_hours: 24,
        ...over,
    })
    expect(error).toBeNull()
    posted.push(data)
    return data
}
const sign = async (who, memoId) => (await clientFor(who)).rpc("sign_memo", { p_memo_id: memoId })
const ackOf = async (memoId, who) =>
    (await svc().from("memo_acknowledgements").select("*").eq("memo_id", memoId).eq("employee_id", ids[who]).maybeSingle()).data
const setSignature = (who, path) => svc().from("employees").update({ signature_path: path }).eq("id", ids[who])

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("employees").update({ signature_path: null }).in("id", CAST_IDS())
    if (uploaded.length) await svc().storage.from("signatures").remove(uploaded)
    // Signed rows can never be deleted (that is the point), so these Memos and their rows stay behind
    // in the throwaway local stack; only the notifications are cleaned up.
    if (posted.length) await svc().from("notifications").delete().in("reference_id", posted)
})

describe("signing", () => {
    it("signs once and stores the time and a copy of the signature path", async () => {
        await setSignature("ordinary", "sig/memo-v1.png")
        const memo = await post()
        const before = Date.now()
        const { data, error } = await sign("ordinary", memo)
        expect(error).toBeNull()
        expect(data.signature_path).toBe("sig/memo-v1.png")

        const row = await ackOf(memo, "ordinary")
        expect(row.signature_path).toBe("sig/memo-v1.png")
        expect(Math.abs(new Date(row.signed_at).getTime() - before)).toBeLessThan(60_000)

        // A later signature does not move the stored copy.
        await setSignature("ordinary", "sig/memo-v2.png")
        expect((await ackOf(memo, "ordinary")).signature_path).toBe("sig/memo-v1.png")
    })

    it("refuses signing twice", async () => {
        await setSignature("dealOwner", "sig/do.png")
        const memo = await post()
        expect((await sign("dealOwner", memo)).error).toBeNull()
        const second = await sign("dealOwner", memo)
        expect(second.error).not.toBeNull()
        expect(second.error.code).toBe("55000")
    })

    it("refuses someone who is not on the list, the poster and a deleted employee", async () => {
        await setSignature("outsider", "sig/out.png")
        await setSignature("hr", "sig/hr.png")
        const memo = await post()
        for (const who of ["outsider", "hr", "deleted"]) {
            const { error } = await sign(who, memo)
            expect(error, who).not.toBeNull()
        }
        expect((await ackOf(memo, "outsider"))).toBeNull()
    })

    it("refuses signing without a saved signature, and the row stays unsigned", async () => {
        await setSignature("support", null)
        const memo = await post()
        const { error } = await sign("support", memo)
        expect(error).not.toBeNull()
        expect(error.code).toBe("22023")
        expect((await ackOf(memo, "support")).signed_at).toBeNull()
    })

    it("refuses an unknown Memo", async () => {
        const { error } = await sign("ordinary", "00000000-0000-0000-0000-000000000000")
        expect(error).not.toBeNull()
    })
})

describe("a signed acknowledgement is final", () => {
    let memo
    let row
    beforeAll(async () => {
        await setSignature("closingSales", "sig/cs.png")
        memo = await post()
        await sign("closingSales", memo)
        row = await ackOf(memo, "closingSales")
    })

    it("takes no direct update or delete from the person or from HR", async () => {
        for (const who of ["closingSales", "hr", "superAdmin"]) {
            const client = await clientFor(who)
            const upd = await client.from("memo_acknowledgements").update({ signature_path: "sig/other.png" }).eq("id", row.id).select()
            expect(upd.data ?? [], `${who} update`).toHaveLength(0)
            const del = await client.from("memo_acknowledgements").delete().eq("id", row.id).select()
            expect(del.data ?? [], `${who} delete`).toHaveLength(0)
        }
        expect(await ackOf(memo, "closingSales")).toMatchObject({ signed_at: row.signed_at, signature_path: "sig/cs.png" })
    })

    it("refuses rewriting or deleting a signed row, for the service role too", async () => {
        const rewrite = await svc().from("memo_acknowledgements").update({ signature_path: "sig/other.png" }).eq("id", row.id)
        expect(rewrite.error).not.toBeNull()
        const unsign = await svc().from("memo_acknowledgements").update({ signed_at: null, signature_path: null }).eq("id", row.id)
        expect(unsign.error).not.toBeNull()
        const del = await svc().from("memo_acknowledgements").delete().eq("id", row.id)
        expect(del.error).not.toBeNull()
        expect((await ackOf(memo, "closingSales")).signature_path).toBe("sig/cs.png")
    })

    it("refuses signing an unsigned row by hand without a signature", async () => {
        const open = await ackOf(memo, "head")
        const { error } = await svc().from("memo_acknowledgements").update({ signed_at: new Date().toISOString() }).eq("id", open.id)
        expect(error).not.toBeNull()
    })
})

describe("who reads a Memo signature file", () => {
    it("lets the signer, HR and Super Admin read it and refuses another employee", async () => {
        const path = `${ids.ordinary}/memo-${crypto.randomUUID()}.png`
        const up = await (await clientFor("ordinary")).storage.from("signatures").upload(path, PNG, { contentType: "image/png" })
        expect(up.error).toBeNull()
        uploaded.push(path)

        for (const who of ["ordinary", "hr", "superAdmin"]) {
            expect((await (await clientFor(who)).storage.from("signatures").download(path)).error, who).toBeNull()
        }
        for (const who of ["dealOwner", "support", "outsider"]) {
            expect((await (await clientFor(who)).storage.from("signatures").download(path)).error, who).toBeTruthy()
        }
    })
})
