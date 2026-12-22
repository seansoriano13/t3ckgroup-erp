import { describe, expect, it } from "vitest"
import { copiesFor, createUploader, findFiles, putBack, safeName, sampleCount, signatureMatches } from "../../../scripts/lib/fileRestore.mjs"
import { supabaseKey } from "../../../scripts/lib/fileSources.mjs"

describe("signatureMatches", () => {
    const bytes = (text) => Buffer.from(text, "latin1")
    it("judges by the type, then by the name", () => {
        expect(signatureMatches(bytes("\xff\xd8\xff\xe0"), "image/jpeg")).toBe(true)
        expect(signatureMatches(bytes("<html>"), "image/png")).toBe(false)
        expect(signatureMatches(bytes("%PDF-1.7"), "application/octet-stream", "a/b.pdf")).toBe(true)
        expect(signatureMatches(bytes("plain"), "text/plain")).toBeNull()
    })
})

describe("finding a stored file", () => {
    const place = { bucket: "b", path: "p/file.png" }
    const exact = supabaseKey("b", "p/file.png", "e2")
    const copies = {
        stored: new Map([["old", new Date(1)], [exact, new Date(2)]]),
        index: {
            files: {
                old: { source: "supabase", places: [place] },
                [exact]: { source: "supabase", places: [place] },
                notStored: { source: "supabase", places: [place] },
                linked: { source: "cloudinary", places: [{ table: "t", column: "c", row: { id: 7 }, link: "x" }] },
            },
        },
    }

    it("gives the stored versions newest first, never one that was not copied", () => {
        expect(findFiles(copies, place).map((f) => f.key)).toEqual([exact, "old"])
    })

    it("takes the version the database lists, else the newest of that path", () => {
        const object = { bucket: "b", path: "p/file.png", etag: "e2" }
        expect(copiesFor(copies, [object])[0].file.key).toBe(exact)
        expect(copiesFor(copies, [{ ...object, etag: "after an upload" }])[0].file.key).toBe(exact)
        expect(copiesFor(copies, [{ ...object, path: "gone" }])[0].file).toBeUndefined()
    })
})

describe("a name to save a file under", () => {
    it("keeps a name with a stray percent sign instead of stopping", () => {
        expect(safeName("bucket/50%off.pdf")).toBe("50_off.pdf")
        expect(safeName("https://res.cloudinary.com/x/image/upload/v1/a%20b.png?x=1")).toBe("a b.png")
    })
})

describe("how many files to sample", () => {
    it("takes a whole number above zero only", () => {
        expect(sampleCount("3")).toBe(3)
        for (const text of ["abc", "0", "-2", "1.5", ""]) expect(() => sampleCount(text)).toThrow(/whole number/)
    })
})

describe("uploading a file back", () => {
    const answer = (status) => ({ ok: status < 300, status, body: { cancel: async () => {} } })
    const upload = { bucket: "b", path: "p/f.png", type: "image/png", bytes: Buffer.from("x") }

    it("tries again after a passing server error", async () => {
        const statuses = [503, 502, 200]
        let calls = 0
        const fetchImpl = async () => answer(statuses[calls++])
        await createUploader({ supabaseUrl: "http://127.0.0.1:54321", serviceKey: "k", fetchImpl, delayMs: 0 })(upload)
        expect(calls).toBe(3)
    })

    it("tries again when the server does not answer", async () => {
        let calls = 0
        const fetchImpl = async () => (calls++ === 0 ? Promise.reject(new Error("reset")) : answer(200))
        await createUploader({ supabaseUrl: "http://127.0.0.1:54321", serviceKey: "k", fetchImpl, delayMs: 0 })(upload)
        expect(calls).toBe(2)
    })

    it("stops at once on a refusal, and after a few server errors", async () => {
        let calls = 0
        const refused = async () => (calls++, answer(400))
        await expect(createUploader({ supabaseUrl: "u", serviceKey: "k", fetchImpl: refused, delayMs: 0 })(upload)).rejects.toThrow(/HTTP 400/)
        expect(calls).toBe(1)
        calls = 0
        const down = async () => (calls++, answer(503))
        await expect(createUploader({ supabaseUrl: "u", serviceKey: "k", fetchImpl: down, delayMs: 0 })(upload)).rejects.toThrow(/HTTP 503/)
        expect(calls).toBe(4)
    })
})

describe("putting files back", () => {
    it("starts no new upload once one has failed", async () => {
        const stored = new Map()
        const files = {}
        const objects = []
        for (let i = 0; i < 5; i++) {
            const key = supabaseKey("b", `f${i}`, `e${i}`)
            stored.set(key, new Date(i))
            files[key] = { source: "supabase", places: [{ bucket: "b", path: `f${i}` }] }
            objects.push({ bucket: "b", path: `f${i}`, etag: `e${i}` })
        }
        const store = { get: async () => Buffer.from("not locked") }
        let uploads = 0
        const failing = async () => {
            uploads++
            throw new Error("down")
        }
        const copies = { stored, index: { files } }
        await expect(putBack({ store, passphrase: "p", copies, objects, upload: failing, concurrency: 1, open: async () => ({ bytes: Buffer.from("x") }) }))
            .rejects.toThrow(/down/)
        expect(uploads).toBe(1)
    })
})
