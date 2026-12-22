import { describe, expect, it } from "vitest"
import { copiesFor, findFiles, signatureMatches } from "../../../scripts/lib/fileRestore.mjs"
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
