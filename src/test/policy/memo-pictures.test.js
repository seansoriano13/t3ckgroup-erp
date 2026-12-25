/**
 * Pictures on a Memo: the database rules.
 *
 * Only HR and Super Admin put pictures on a Memo or change them. Whoever may read the Memo may open its
 * pictures, and nobody else. A Small fix keeps signatures and the edit record says what the pictures were; a New
 * version asks everyone again. A call that leaves the pictures out never drops them.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const posted = []
const files = []
const pic = (name) => ({ path: `hr/${name}`, name })
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")

const tryPost = async (who, over = {}) =>
    (await clientFor(who)).rpc("post_memo", {
        p_subject: `${MARKER} subject`,
        p_body: "",
        p_audience_all: false,
        p_departments: ["SALES"],
        p_pinned_hours: 24,
        p_pictures: [pic("a.png"), pic("b.png")],
        ...over,
    })
const post = async (over) => {
    const { data, error } = await tryPost("hr", over)
    expect(error).toBeNull()
    posted.push(data)
    return data
}
const edit = async (who, fn, memo, over = {}) =>
    (await clientFor(who)).rpc(fn, { p_memo_id: memo, p_subject: `${MARKER} edited`, p_body: "", ...over })
const versions = async (memo) => (await svc().from("memo_versions").select("*").eq("memo_id", memo).order("version")).data
const upload = async (who, path, type = "image/png") => {
    const res = await (await clientFor(who)).storage.from("memo-pdfs").upload(path, PNG, { contentType: type })
    if (!res.error) files.push(path)
    return res
}
const canOpen = async (who, path) => !(await (await clientFor(who)).storage.from("memo-pdfs").createSignedUrl(path, 60)).error

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("employees").update({ signature_path: null }).in("id", CAST_KEYS.map((k) => ids[k]))
    if (files.length) await svc().storage.from("memo-pdfs").remove(files)
    if (posted.length) await svc().from("notifications").delete().in("reference_id", posted)
})

describe("posting", () => {
    it("takes pictures in place of the document, in order, for HR and Super Admin only", async () => {
        const memo = await post()
        const [v1] = await versions(memo)
        expect(v1.pictures).toEqual([pic("a.png"), pic("b.png")])
        expect((await tryPost("ordinary")).error?.code).toBe("42501")
    })

    it("refuses a Memo with nothing to read, too many pictures, and a picture without a file", async () => {
        expect((await tryPost("hr", { p_pictures: [] })).error?.code).toBe("22023")
        expect((await tryPost("hr", { p_pictures: null })).error?.code).toBe("22023")
        expect((await tryPost("hr", { p_pictures: Array.from({ length: 21 }, (_, i) => pic(`${i}.png`)) })).error?.code).toBe("22023")
        expect((await tryPost("hr", { p_pictures: [{ name: "a.png" }] })).error?.code).toBe("22023")
        expect((await tryPost("hr", { p_pictures: ["a.png"] })).error?.code).toBe("22023")
    })
})

describe("changing the pictures", () => {
    it("a Small fix keeps the signature and records what the pictures were", async () => {
        await svc().from("employees").update({ signature_path: "sig/pic.png" }).eq("id", ids.ordinary)
        const memo = await post()
        expect((await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })).error).toBeNull()

        expect((await edit("hr", "edit_memo_small", memo, { p_pictures: [pic("b.png"), pic("c.png")] })).error).toBeNull()

        const all = await versions(memo)
        expect(all).toHaveLength(1)
        expect(all[0].pictures).toEqual([pic("b.png"), pic("c.png")])
        const ack = (await svc().from("memo_acknowledgements").select("signed_at").eq("memo_id", memo).eq("employee_id", ids.ordinary).single()).data
        expect(ack.signed_at).not.toBeNull()
        const [record] = (await (await clientFor("hr")).from("memo_version_edits").select("*").eq("memo_id", memo)).data
        expect(record.old_pictures).toEqual([pic("a.png"), pic("b.png")])
    })

    it("a New version asks for signatures again and leaves the earlier pictures on the earlier Version", async () => {
        const memo = await post()
        expect((await edit("superAdmin", "post_memo_version", memo, { p_pictures: [pic("z.png")] })).error).toBeNull()
        const [v1, v2] = await versions(memo)
        expect(v1.pictures).toEqual([pic("a.png"), pic("b.png")])
        expect(v2.pictures).toEqual([pic("z.png")])
        const ack = (await svc().from("memo_acknowledgements").select("signed_at").eq("version_id", v2.id).eq("employee_id", ids.ordinary).single()).data
        expect(ack.signed_at).toBeNull()
    })

    it("a call from the older app, which leaves the pictures out, keeps them", async () => {
        const memo = await post()
        expect((await edit("hr", "edit_memo_small", memo)).error).toBeNull()
        expect((await edit("hr", "post_memo_version", memo)).error).toBeNull()
        for (const v of await versions(memo)) expect(v.pictures).toEqual([pic("a.png"), pic("b.png")])
    })

    it("cannot leave a Memo with nothing to read, and is refused to everyone else", async () => {
        const memo = await post()
        for (const fn of ["edit_memo_small", "post_memo_version"]) {
            expect((await edit("hr", fn, memo, { p_pictures: [] })).error?.code, fn).toBe("22023")
            for (const who of ["ordinary", "outsider"]) {
                expect((await edit(who, fn, memo, { p_pictures: [pic("x.png")] })).error?.code, `${who} ${fn}`).toBe("42501")
            }
        }
        const direct = await (await clientFor("ordinary")).from("memo_versions").update({ pictures: [] }).eq("memo_id", memo).select()
        expect(direct.data ?? []).toHaveLength(0)
        expect((await versions(memo))[0].pictures).toHaveLength(2)
    })
})

describe("the picture files", () => {
    it("are uploaded by HR only, as JPG, PNG or WebP", async () => {
        const base = `${ids.hr}/${crypto.randomUUID()}`
        expect((await upload("hr", `${base}.png`)).error).toBeNull()
        expect((await upload("hr", `${base}.gif`, "image/gif")).error).not.toBeNull()
        expect((await upload("ordinary", `${ids.ordinary}/${crypto.randomUUID()}.png`)).error).not.toBeNull()
    })

    it("open for whoever may read the Memo and for nobody else", async () => {
        const path = `${ids.hr}/${crypto.randomUUID()}.png`
        expect((await upload("hr", path)).error).toBeNull()
        const memo = await post({ p_pictures: [{ path, name: "poster.png" }] })
        expect(await canOpen("ordinary", path)).toBe(true)
        expect(await canOpen("hr", path)).toBe(true)

        const hidden = `${ids.hr}/${crypto.randomUUID()}.png`
        expect((await upload("hr", hidden)).error).toBeNull()
        await post({ p_departments: [`${MARKER} nobody`], p_pictures: [{ path: hidden, name: "poster.png" }] })
        expect(await canOpen("hr", hidden)).toBe(true)
        expect(await canOpen("ordinary", hidden)).toBe(false)

        // Taken off by a Small fix: no longer readable.
        expect((await edit("hr", "edit_memo_small", memo, { p_pictures: [pic("a.png")] })).error).toBeNull()
        expect(await canOpen("ordinary", path)).toBe(false)
    })
})

describe("a cropped picture and its original", () => {
    const EDIT = { rotate: 90, flipH: false, flipV: true, crop: { x: 0.1, y: 0, w: 0.5, h: 1 } }
    const put = async () => {
        const path = `${ids.hr}/${crypto.randomUUID()}.png`
        expect((await upload("hr", path)).error).toBeNull()
        return path
    }
    /** Every way a signed-in browser can ask the storage for a file. */
    const routes = async (who, path) => {
        const bucket = (await clientFor(who)).storage.from("memo-pdfs")
        const folder = path.slice(0, path.lastIndexOf("/"))
        const signed = await bucket.createSignedUrl(path, 60)
        const many = await bucket.createSignedUrls([path], 60)
        const direct = await bucket.download(path)
        const copied = await bucket.copy(path, `${folder}/${crypto.randomUUID()}.png`)
        const listed = await bucket.list(folder, { limit: 1000 })
        const open = await fetch(bucket.getPublicUrl(path).data.publicUrl)
        return {
            signed: !signed.error,
            many: !!many.data?.[0]?.signedUrl,
            direct: !direct.error,
            copied: !copied.error,
            listed: (listed.data ?? []).some((f) => path.endsWith(f.name)),
            open: open.ok,
        }
    }
    const NONE = { signed: false, many: false, direct: false, copied: false, listed: false, open: false }

    it("keeps the original and the edit, and nothing else that was sent", async () => {
        const memo = await post({ p_pictures: [{ ...pic("cut.png"), source: "hr/a.png", edit: { ...EDIT, extra: 1 }, other: "x" }, pic("b.png")] })
        expect((await versions(memo))[0].pictures).toEqual([{ ...pic("cut.png"), source: "hr/a.png", edit: EDIT }, pic("b.png")])
    })

    it("refuses half an edit", async () => {
        for (const bad of [{ source: "hr/a.png" }, { edit: EDIT }, { source: "hr/a.png", edit: { ...EDIT, rotate: 45 } }, { source: "hr/a.png", edit: { ...EDIT, crop: { x: 0 } } }]) {
            expect((await tryPost("hr", { p_pictures: [{ ...pic("cut.png"), ...bad }] })).error?.code, JSON.stringify(bad)).toBe("22023")
        }
    })

    it("a reader opens the cropped picture but cannot get the original by any route; HR and Super Admin can", async () => {
        const [cut, original] = [await put(), await put()]
        await post({ p_pictures: [{ path: cut, name: "a.png", source: original, edit: EDIT }] })
        expect(await canOpen("ordinary", cut)).toBe(true)
        expect(await routes("ordinary", original)).toEqual(NONE)
        for (const who of ["hr", "superAdmin"]) expect(await canOpen(who, original), who).toBe(true)
    })

    it("cropping a picture that was already posted whole closes the whole one to readers, by Small fix or New version", async () => {
        for (const fn of ["edit_memo_small", "post_memo_version"]) {
            const [cut, original] = [await put(), await put()]
            const memo = await post({ p_pictures: [{ path: original, name: "a.png" }] })
            expect(await canOpen("ordinary", original), fn).toBe(true)
            expect((await edit("hr", fn, memo, { p_pictures: [{ path: cut, name: "a.png", source: original, edit: EDIT }] })).error).toBeNull()
            expect(await routes("ordinary", original), fn).toEqual(NONE)
            expect(await canOpen("ordinary", cut), fn).toBe(true)

            // Back to the original: readers see it again.
            expect((await edit("hr", fn, memo, { p_pictures: [{ path: original, name: "a.png" }] })).error).toBeNull()
            expect(await canOpen("ordinary", original), fn).toBe(true)
        }
    })
})
