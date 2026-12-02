/**
 * Chat and log entries are written as yourself, on records you can see.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { tryInsert, tryUpdate, RLS_VIOLATION } from "./support/access.js"
import { MARKER, makeSor, makeTask, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
let taskId, groupTaskId, sorId, sorTaskId, systemEntryId
let taskEntryId, groupEntryId

const entry = (id, author, type = "COMMENT") => ({ task_id: id, author_id: author, type, content: `${MARKER} entry` })

beforeAll(async () => {
    await ensureCastLoaded()
    taskId = await makeTask({ loggedBy: ids.ordinary })
    groupTaskId = (await makeGroupTask({ createdBy: ids.head, memberId: ids.ordinary })).taskId
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })

    const t = await svc().from("task_activity").insert(entry(taskId, ids.hr)).select("id").single()
    if (t.error) throw new Error(t.error.message)
    taskEntryId = t.data.id
    const sys = await svc().from("task_activity").insert(entry(taskId, null, "SYSTEM")).select("id").single()
    if (sys.error) throw new Error(sys.error.message)
    systemEntryId = sys.data.id
    const st = await svc()
        .from("tasks")
        .insert({ logged_by: ids.ordinary, opportunity_id: sorId, task_description: `${MARKER} SOR task`, project_title: `${MARKER} Internal` })
        .select("id")
        .single()
    if (st.error) throw new Error(st.error.message)
    sorTaskId = st.data.id
    const g = await svc().from("committee_task_activity").insert(entry(groupTaskId, ids.head)).select("id").single()
    if (g.error) throw new Error(g.error.message)
    groupEntryId = g.data.id
})

afterAll(async () => {
    await svc().from("task_activity").delete().eq("task_id", taskId)
    await svc().from("task_activity").delete().eq("task_id", sorTaskId)
    await svc().from("tasks").delete().eq("id", sorTaskId)
    await svc().from("tasks").delete().eq("id", taskId)
    await svc().from("committee_task_activity").delete().eq("task_id", groupTaskId)
    await svc().from("committee_task_logs").delete().eq("committee_task_id", groupTaskId)
    await svc().from("committee_task_members").delete().eq("committee_task_id", groupTaskId)
    await svc().from("committee_tasks").delete().eq("id", groupTaskId)
    await svc().from("sales_opportunity_logs").delete().eq("opportunity_id", sorId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
})

describe("task chat", () => {
    it("takes an entry written as yourself on your own task", async () => {
        const res = await tryInsert(await clientFor("ordinary"), "task_activity", entry(taskId, ids.ordinary))
        expect(res.ok).toBe(true)
    })

    it("refuses an entry written as someone else", async () => {
        const res = await tryInsert(await clientFor("ordinary"), "task_activity", entry(taskId, ids.hr))
        expect(res.ok).toBe(false)
        expect(res.code).toBe(RLS_VIOLATION)
    })

    it("refuses an entry on a task the writer is not part of", async () => {
        const res = await tryInsert(await clientFor("outsider"), "task_activity", entry(taskId, ids.outsider))
        expect(res.ok).toBe(false)
    })

    it("keeps HR notes to HR", async () => {
        const ordinary = await tryInsert(await clientFor("ordinary"), "task_activity", entry(taskId, ids.ordinary, "HR_NOTE"))
        expect(ordinary.ok).toBe(false)
        const hr = await tryInsert(await clientFor("hr"), "task_activity", entry(taskId, ids.hr, "HR_NOTE"))
        expect(hr.ok).toBe(true)
    })

    it("allows a system entry without an author but not a comment", async () => {
        const client = await clientFor("ordinary")
        expect((await tryInsert(client, "task_activity", entry(taskId, null, "SYSTEM"))).ok).toBe(true)
        expect((await tryInsert(client, "task_activity", entry(taskId, null, "COMMENT"))).ok).toBe(false)
    })

    it("refuses an author-less system entry from someone who is not part of the task", async () => {
        const res = await tryInsert(await clientFor("outsider"), "task_activity", entry(taskId, null, "SYSTEM"))
        expect(res.ok).toBe(false)
    })

    it("does not let an outsider change an author-less system entry", async () => {
        const res = await tryUpdate(await clientFor("outsider"), "task_activity", systemEntryId, { content: "changed" })
        expect(res.affected).toBe(0)
    })

    it("lets a head add a system entry", async () => {
        const res = await tryInsert(await clientFor("head"), "task_activity", entry(taskId, null, "SYSTEM"))
        expect(res.ok).toBe(true)
    })

    it("lets the Deal Owner add a system entry to a task on their SOR", async () => {
        // Inserted the way the app does it, without reading the row back: the chat itself is read by the people on the task.
        const { error } = await (await clientFor("dealOwner")).from("task_activity").insert(entry(sorTaskId, null, "SYSTEM"))
        expect(error).toBeNull()
    })

    it("does not let an outsider change someone else's entry", async () => {
        const res = await tryUpdate(await clientFor("outsider"), "task_activity", taskEntryId, { content: "changed" })
        expect(res.affected).toBe(0)
    })
})

describe("Group Task chat", () => {
    it("takes an entry written as yourself", async () => {
        const res = await tryInsert(await clientFor("ordinary"), "committee_task_activity", entry(groupTaskId, ids.ordinary))
        expect(res.ok).toBe(true)
    })

    it("refuses an entry written as someone else", async () => {
        const res = await tryInsert(await clientFor("ordinary"), "committee_task_activity", entry(groupTaskId, ids.head))
        expect(res.ok).toBe(false)
    })

    it("refuses an entry on a Group Task the writer cannot see", async () => {
        const res = await tryInsert(await clientFor("outsider"), "committee_task_activity", entry(groupTaskId, ids.outsider))
        expect(res.ok).toBe(false)
    })

    it("does not let an outsider change someone else's entry", async () => {
        const res = await tryUpdate(await clientFor("outsider"), "committee_task_activity", groupEntryId, { content: "changed" })
        expect(res.affected).toBe(0)
    })
})

describe("Group Task audit log", () => {
    const log = (actor) => ({ committee_task_id: groupTaskId, action: "TEST", actor_id: actor, details: {} })

    it("stamps the signed-in person when no actor is given", async () => {
        const res = await tryInsert(await clientFor("ordinary"), "committee_task_logs", log(null))
        expect(res.ok).toBe(true)
        const row = await svc().from("committee_task_logs").select("actor_id").eq("id", res.id).single()
        expect(row.data.actor_id).toBe(ids.ordinary)
    })

    it("refuses an entry naming someone else", async () => {
        const res = await tryInsert(await clientFor("ordinary"), "committee_task_logs", log(ids.head))
        expect(res.ok).toBe(false)
    })

    it("refuses someone who is not on the Group Task", async () => {
        const res = await tryInsert(await clientFor("outsider"), "committee_task_logs", log(null))
        expect(res.ok).toBe(false)
    })
})

describe("SOR timeline", () => {
    const note = (author) => ({ opportunity_id: sorId, author_id: author, type: "SYSTEM", content: `${MARKER} note` })

    it("refuses an author-less note from someone who cannot see the SOR", async () => {
        const res = await tryInsert(await clientFor("outsider"), "sales_opportunity_logs", note(null))
        expect(res.ok).toBe(false)
    })

    it("takes an author-less note from the deal owner", async () => {
        const res = await tryInsert(await clientFor("dealOwner"), "sales_opportunity_logs", note(null))
        expect(res.ok).toBe(true)
    })
})
