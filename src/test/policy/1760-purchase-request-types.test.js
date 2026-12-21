/**
 * A Purchase Request's type is a list the business edits (purchase_request_types,
 * 20270115121000_purchase_request_types.sql): the database rules.
 *
 *   the migration seeds Project and Direct, readable by anyone signed in
 *   Purchasing access and Super Admins add, rename and switch types off; anyone else is refused
 *   nobody adds a keyed type, changes a key, or deletes a type through the API
 *   Project can't be switched off, and one type for requests without an SOR stays on
 *   a request with an SOR is always Project; one without gets the type it names, or the first one on
 *   purchase_request_open refuses Project and a type that is off
 *   purchase_request_set_type: the Requester or Purchasing changes a Direct request's type and a history line says so;
 *   anyone else is refused, and an SOR request stays Project
 *   purchase_request_queue returns the type
 * `outsider` is given Purchasing access for the run; `ordinary` has none. Every row a test adds is removed again.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { tryDelete, tryInsert, tryUpdate, RLS_VIOLATION } from "./support/access.js"
import { makeSor, MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const NAME = `zz-type-${Date.now().toString(36)}`
const createdTypes = []
const createdRequests = []
const createdSors = []
const item = { name: `${MARKER} Pen`, quantity: 2, unit: "pc", description: "" }

let projectType, directType, officeType

const typeOf = async (requestId) => {
    const { data } = await svc().from("purchase_requests").select("type_id").eq("id", requestId).single()
    return data.type_id
}

const open = async (who, extra = {}) => {
    const { data, error } = await rpc(who, "purchase_request_open", { p_title: `${MARKER} ${NAME}`, p_items: [item], ...extra })
    if (!error) createdRequests.push(data)
    return { data, error }
}

beforeAll(async () => {
    await ensureCastLoaded()
    const { error } = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (error) throw new Error(error.message)
    const { data: types } = await svc().from("purchase_request_types").select("*")
    projectType = types.find((t) => t.key === "project")
    directType = types.find((t) => t.key === "direct")
    const added = await tryInsert(await clientFor("outsider"), "purchase_request_types", { label: `${NAME} office`, sort: 9000 })
    if (!added.ok) throw new Error(`could not add a type: ${added.message}`)
    createdTypes.push(added.id)
    officeType = added.id
})

afterAll(async () => {
    if (createdRequests.length) await svc().from("purchase_requests").delete().in("id", createdRequests)
    if (createdSors.length) await svc().from("sales_opportunities").delete().in("id", createdSors)
    if (createdTypes.length) await svc().from("purchase_request_types").delete().in("id", createdTypes)
    await svc().from("purchase_request_types").update({ active: true }).in("key", ["project", "direct"])
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("purchase_request_types (the list)", () => {
    it("starts with Project and Direct, readable by anyone signed in", async () => {
        const { data, error } = await (await clientFor("ordinary")).from("purchase_request_types").select("key, label, active")
        expect(error).toBeNull()
        expect(data.find((t) => t.key === "project")).toMatchObject({ active: true })
        expect(data.find((t) => t.key === "direct")).toMatchObject({ active: true })
    })

    it("lets Purchasing access rename and switch off a type, and a Super Admin add one", async () => {
        const client = await clientFor("outsider")
        expect((await tryUpdate(client, "purchase_request_types", officeType, { label: `${NAME} office b` })).affected).toBe(1)
        const extra = await tryInsert(await clientFor("superAdmin"), "purchase_request_types", { label: `${NAME} sa`, sort: 9001 })
        expect(extra.ok).toBe(true)
        createdTypes.push(extra.id)
        expect((await tryUpdate(client, "purchase_request_types", extra.id, { active: false })).affected).toBe(1)
    })

    it("refuses anyone else an add or a change", async () => {
        const client = await clientFor("ordinary")
        expect(await tryInsert(client, "purchase_request_types", { label: `${NAME} no`, sort: 9002 })).toMatchObject({
            ok: false,
            code: RLS_VIOLATION,
        })
        expect((await tryUpdate(client, "purchase_request_types", directType.id, { label: "changed" })).affected).toBe(0)
        const { data } = await svc().from("purchase_request_types").select("label").eq("id", directType.id).single()
        expect(data.label).toBe(directType.label)
    })

    it("never lets anyone add a keyed type, change a key, or delete a type", async () => {
        const client = await clientFor("outsider")
        expect((await tryInsert(client, "purchase_request_types", { key: "direct", label: `${NAME} key`, sort: 9003 })).ok).toBe(false)
        expect((await tryUpdate(client, "purchase_request_types", officeType, { key: "direct" })).ok).toBe(false)
        for (const who of ["outsider", "superAdmin", "ordinary"]) {
            expect((await tryDelete(await clientFor(who), "purchase_request_types", officeType)).affected).toBe(0)
        }
    })

    it("refuses a second type with the same name, ignoring case and spaces", async () => {
        const dup = await tryInsert(await clientFor("outsider"), "purchase_request_types", {
            label: `  ${directType.label.toUpperCase()} `,
            sort: 9004,
        })
        expect(dup).toMatchObject({ ok: false, code: "23505" })
    })

    it("keeps Project on, and one type for requests without an SOR", async () => {
        const client = await clientFor("outsider")
        const project = await tryUpdate(client, "purchase_request_types", projectType.id, { active: false })
        expect(project.ok).toBe(false)
        expect(project.message).toMatch(/Project type cannot be switched off/i)

        const { data: on } = await svc().from("purchase_request_types").select("id, key").eq("active", true)
        const others = on.filter((t) => t.key !== "project")
        const [keep, ...rest] = others
        try {
            for (const t of rest) await svc().from("purchase_request_types").update({ active: false }).eq("id", t.id)
            const last = await tryUpdate(client, "purchase_request_types", keep.id, { active: false })
            expect(last.ok).toBe(false)
            expect(last.message).toMatch(/at least one type/i)
        } finally {
            await svc().from("purchase_request_types").update({ active: true }).in("id", others.map((t) => t.id))
        }
    })
})

describe("a request's type", () => {
    it("is Project for a request with an SOR, whatever it names", async () => {
        const sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
        createdSors.push(sorId)
        const { data, error } = await svc()
            .from("purchase_requests")
            .insert({ opportunity_id: sorId, created_by: ids.dealOwner, type_id: officeType })
            .select("id, type_id")
            .single()
        expect(error).toBeNull()
        createdRequests.push(data.id)
        expect(data.type_id).toBe(projectType.id)
    })

    it("is the type a Direct request is opened with, or the first one on", async () => {
        const named = await open("ordinary", { p_type_id: officeType })
        expect(named.error).toBeNull()
        expect(await typeOf(named.data)).toBe(officeType)

        const plain = await open("ordinary")
        expect(plain.error).toBeNull()
        // The first type that is on, Project aside (a type the business added has no key).
        const { data: firstOn } = await svc()
            .from("purchase_request_types")
            .select("id")
            .eq("active", true)
            .or("key.is.null,key.neq.project")
            .order("sort")
            .order("label")
            .limit(1)
        expect(await typeOf(plain.data)).toBe(firstOn[0].id)
    })

    it("refuses Project and a type that is off when opening a request", async () => {
        const project = await open("ordinary", { p_type_id: projectType.id })
        expect(project.error?.message).toMatch(/only for requests raised from an SOR/i)

        const off = await tryInsert(await clientFor("outsider"), "purchase_request_types", { label: `${NAME} off`, sort: 9005 })
        createdTypes.push(off.id)
        await svc().from("purchase_request_types").update({ active: false }).eq("id", off.id)
        const refused = await open("ordinary", { p_type_id: off.id })
        expect(refused.error?.message).toMatch(/switched off/i)
    })

    it("lets the Requester change it, and writes a history line", async () => {
        const { data: requestId } = await open("ordinary", { p_type_id: directType.id })
        const { error } = await rpc("ordinary", "purchase_request_set_type", { p_request_id: requestId, p_type_id: officeType })
        expect(error).toBeNull()
        expect(await typeOf(requestId)).toBe(officeType)
        const { data: lines } = await svc()
            .from("purchase_request_messages")
            .select("content, metadata, author_id")
            .eq("request_id", requestId)
            .eq("metadata->>event", "type_set")
        expect(lines).toHaveLength(1)
        expect(lines[0].author_id).toBe(ids.ordinary)
        expect(lines[0].content).toMatch(/^Type changed from .+ to .+\.$/)
        expect(lines[0].metadata.previous_type_id).toBe(directType.id)
        expect(lines[0].metadata.type_id).toBe(officeType)
    })

    it("refuses anyone who is neither the Requester nor Purchasing", async () => {
        const { data: requestId } = await open("ordinary", { p_type_id: officeType })
        const { error } = await rpc("dealOwner", "purchase_request_set_type", { p_request_id: requestId, p_type_id: directType.id })
        expect(error).not.toBeNull()
        expect(await typeOf(requestId)).toBe(officeType)
    })

    it("never moves an SOR request off Project", async () => {
        const sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
        createdSors.push(sorId)
        const { data } = await svc()
            .from("purchase_requests")
            .insert({ opportunity_id: sorId, created_by: ids.dealOwner })
            .select("id")
            .single()
        createdRequests.push(data.id)
        const { error } = await rpc("superAdmin", "purchase_request_set_type", { p_request_id: data.id, p_type_id: officeType })
        expect(error?.message).toMatch(/always the Project type/i)
    })

    it("comes back on the Purchase Requests list", async () => {
        const { data: requestId } = await open("ordinary", { p_type_id: officeType })
        const { data, error } = await rpc("ordinary", "purchase_request_queue", { p_request_id: requestId })
        expect(error).toBeNull()
        expect(data[0]).toMatchObject({ type_id: officeType, type_key: null })
        expect(data[0].type_label).toMatch(new RegExp(NAME))
    })
})
