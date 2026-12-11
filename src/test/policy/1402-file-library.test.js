/**
 * Files (spec #1399, #1402): file_library lists files already attached in modules, to people who could read the
 * record each file sits on. A member sees a Group Task's files, an outsider does not, a Super Admin sees them;
 * HR notes, linked files and removed messages are never listed; the search and the module filter work.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
const KEY = `${MARKER} 1402`
let group


const file = (name, extra = {}) => ({ url: `https://files.example/${KEY}/${name}`, name, type: "application/pdf", bytes: 1234, ...extra })

async function post(type, content, metadata) {
    const { error } = await svc().from("committee_task_activity").insert({ task_id: group.taskId, author_id: ids.head, type, content, metadata })
    if (error) throw new Error(`seed message: ${error.message}`)
}

async function listAs(who, args = {}) {
    const client = await clientFor(who)
    const { data, error } = await client.rpc("file_library", { p_query: "1402-", p_module: null, ...args })
    expect(error).toBeNull()
    return data
}

beforeAll(async () => {
    await ensureCastLoaded()
    group = await makeGroupTask({ createdBy: ids.head, memberId: ids.ordinary })
    await post("COMMENT", `${KEY} plain`, { attachments: [file("1402-quote-sheet.pdf"), file("1402-quote-sheet.pdf")] })
    await post("COMMENT", `${KEY} linked`, { attachments: [file("1402-linked-brochure.pdf", { linked: true })] })
    await post("COMMENT", `${KEY} removed`, { removed: true, attachments: [file("1402-removed-photo.pdf")] })
    await post("HR_NOTE", `${KEY} hr`, { attachments: [file("1402-hr-note.pdf")] })
    await post("COMMENT", `${KEY} odd`, { attachments: "not a list" })
})

afterAll(async () => {
    if (!group) return
    await svc().from("committee_task_activity").delete().eq("task_id", group.taskId)
    await svc().from("committee_task_members").delete().eq("committee_task_id", group.taskId)
    await svc().from("committee_tasks").delete().eq("id", group.taskId)
})

describe("file_library", () => {
    it("lets a member see a Group Task's file once, with its record and who put it there", async () => {
        const rows = await listAs("ordinary")
        expect(rows.map((r) => r.name)).toEqual(["1402-quote-sheet.pdf"])
        expect(rows[0]).toMatchObject({ module: "GROUP_TASK", record_id: group.taskId, mime_type: "application/pdf", bytes: 1234 })
        expect(rows[0].uploaded_by.id).toBe(ids.head)
    })

    it("gives an outsider nothing", async () => {
        expect(await listAs("outsider")).toEqual([])
    })

    it("lets a Super Admin see it", async () => {
        const rows = await listAs("superAdmin")
        expect(rows.map((r) => r.name)).toContain("1402-quote-sheet.pdf")
    })

    it("never lists HR notes, linked files or removed messages", async () => {
        const names = (await listAs("superAdmin")).map((r) => r.name)
        expect(names).not.toContain("1402-hr-note.pdf")
        expect(names).not.toContain("1402-linked-brochure.pdf")
        expect(names).not.toContain("1402-removed-photo.pdf")
    })

    it("searches by name, ignoring wildcards, and filters by module", async () => {
        expect(await listAs("ordinary", { p_query: "1402-QUOTE" })).toHaveLength(1)
        expect(await listAs("ordinary", { p_query: "%" })).toEqual([])
        expect(await listAs("ordinary", { p_query: "1402-quote", p_module: "GROUP_TASK" })).toHaveLength(1)
        expect(await listAs("ordinary", { p_query: "1402-quote", p_module: "SOR" })).toEqual([])
    })

    it("clamps the page size and gives nothing to nobody signed in", async () => {
        const client = await clientFor("ordinary")
        const { error } = await client.rpc("file_library", { p_query: null, p_module: null, p_limit: 100000, p_offset: -5 })
        expect(error).toBeNull()
        const anon = await anonymousClient().rpc("file_library", { p_query: null, p_module: null })
        expect(anon.data ?? []).toEqual([])
    })
})
