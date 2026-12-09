/**
 * HR attachments in the private `hr-attachments` bucket (#1620, spec #1587), against the real database.
 *
 * A file sits at `<applicant id>/<uuid>-<name>`. The applicant, their head, and HR / leave managers can read it
 * once an application lists it; another employee cannot, and a signed link stops working when it expires.
 * Needs the local Supabase stack (`pnpm test:db`).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"

const svc = () => serviceClient()
const BUCKET = "hr-attachments"
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])

const canOpen = async (who, path) => {
    const { data, error } = await (await clientFor(who)).storage.from(BUCKET).createSignedUrl(path, 60)
    return !error && Boolean(data?.signedUrl)
}

// Cast: an employee, their head, an HR user and an unrelated employee.
const applicant = "ordinary"
const head = "head"
const hr = "hr"
const stranger = "outsider"
let leaveId
let path
const strayPaths = []

beforeAll(async () => {
    await ensureCastLoaded()
    path = `${ids[applicant]}/${crypto.randomUUID()}-medical.pdf`
    const up = await (await clientFor(applicant)).storage.from(BUCKET).upload(path, PDF, { contentType: "application/pdf" })
    if (up.error) throw up.error

    const { data, error } = await svc()
        .from("sil_leaves")
        .insert({
            employee_id: ids[applicant],
            head_id: ids[head],
            date: "2027-03-01",
            hours: 8,
            reason: "Sick",
            attachments: [{ path, bucket: BUCKET, name: "medical.pdf", type: "application/pdf", bytes: PDF.length }],
        })
        .select("id")
        .single()
    if (error) throw error
    leaveId = data.id
})

afterAll(async () => {
    if (leaveId) await svc().from("sil_leaves").delete().eq("id", leaveId)
    await svc().storage.from(BUCKET).remove([path, ...strayPaths].filter(Boolean))
})

describe("who opens an HR attachment", () => {
    it("is a private bucket", async () => {
        const { data } = await svc().storage.getBucket(BUCKET)
        expect(data.public).toBe(false)
    })

    it("lets the applicant, their head and HR open it", async () => {
        expect(await canOpen(applicant, path)).toBe(true)
        expect(await canOpen(head, path)).toBe(true)
        expect(await canOpen(hr, path)).toBe(true)
    })

    it("does not let another employee open it, not even with the exact path", async () => {
        expect(await canOpen(stranger, path)).toBe(false)
        const { data } = await (await clientFor(stranger)).storage.from(BUCKET).download(path)
        expect(data).toBeNull()
    })

    it("follows the application: once it no longer lists the file, only the applicant and HR-owned folder rule remain", async () => {
        const { error } = await svc().from("sil_leaves").update({ attachments: [] }).eq("id", leaveId)
        expect(error).toBeNull()
        expect(await canOpen(applicant, path)).toBe(true)
        expect(await canOpen(head, path)).toBe(false)
        await svc()
            .from("sil_leaves")
            .update({ attachments: [{ path, bucket: BUCKET, name: "medical.pdf", type: "application/pdf", bytes: PDF.length }] })
            .eq("id", leaveId)
    })

    it("an expired signed link no longer works", async () => {
        const { data } = await (await clientFor(applicant)).storage.from(BUCKET).createSignedUrl(path, 1)
        await new Promise((r) => setTimeout(r, 2500))
        const res = await fetch(data.signedUrl)
        expect(res.ok).toBe(false)
    })
})

describe("who adds an HR attachment", () => {
    it("lets an employee add to their own folder, not to someone else's", async () => {
        const own = `${ids[applicant]}/${crypto.randomUUID()}-own.pdf`
        const other = `${ids[head]}/${crypto.randomUUID()}-other.pdf`
        strayPaths.push(own, other)
        const client = await clientFor(applicant)
        expect((await client.storage.from(BUCKET).upload(own, PDF, { contentType: "application/pdf" })).error).toBeNull()
        expect((await client.storage.from(BUCKET).upload(other, PDF, { contentType: "application/pdf" })).error).not.toBeNull()
    })

    it("lets HR file on an employee's behalf", async () => {
        const onBehalf = `${ids[applicant]}/${crypto.randomUUID()}-by-hr.pdf`
        strayPaths.push(onBehalf)
        const { error } = await (await clientFor(hr)).storage.from(BUCKET).upload(onBehalf, PDF, { contentType: "application/pdf" })
        expect(error).toBeNull()
    })
})
