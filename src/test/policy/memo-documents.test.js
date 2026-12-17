/**
 * Memo documents and the signing list everyone can see: the database rules.
 *
 * A Memo needs its document or its text. Anyone who may read a Memo reads who has signed it; the signature
 * itself reaches HR and Super Admin only, and the acknowledgement rows stay closed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const posted = []
const tryPost = async (over = {}) =>
    (await clientFor("hr")).rpc("post_memo", {
        p_subject: `${MARKER} subject`,
        p_body: "",
        p_audience_all: false,
        p_departments: ["SALES"],
        p_pinned_hours: 24,
        p_pdf_path: "hr/memo.docx",
        p_pdf_name: "memo.docx",
        ...over,
    })
const post = async (over) => {
    const { data, error } = await tryPost(over)
    expect(error).toBeNull()
    posted.push(data)
    return data
}
const list = async (who, memo) => (await clientFor(who)).rpc("memo_signing_list", { p_memo_id: memo })

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("employees").update({ signature_path: null }).in("id", CAST_KEYS.map((k) => ids[k]))
    if (posted.length) await svc().from("notifications").delete().in("reference_id", posted)
})

describe("the document", () => {
    it("stands in for the text, and one of the two is needed", async () => {
        await post()
        expect((await tryPost({ p_pdf_path: null, p_pdf_name: null })).error?.code).toBe("22023")
    })
})

describe("memo_signing_list", () => {
    it("shows the names to anyone in the audience, and the signature to HR and Super Admin only", async () => {
        await svc().from("employees").update({ signature_path: "sig/list.png" }).eq("id", ids.ordinary)
        const memo = await post()
        expect((await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })).error).toBeNull()

        const mine = await list("ordinary", memo)
        expect(mine.error).toBeNull()
        expect(mine.data.length).toBeGreaterThan(1)
        expect(mine.data.find((r) => r.employee_id === ids.ordinary).signed_at).not.toBeNull()
        expect(mine.data.every((r) => r.signature_path === null)).toBe(true)

        for (const who of ["hr", "superAdmin"]) {
            const { data } = await list(who, memo)
            expect(data.find((r) => r.employee_id === ids.ordinary).signature_path, who).toBe("sig/list.png")
        }
    })

    it("refuses someone outside the audience", async () => {
        const memo = await post({ p_departments: [`${MARKER} nobody`] })
        expect((await list("ordinary", memo)).error?.code).toBe("42501")
    })
})
