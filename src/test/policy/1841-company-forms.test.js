/**
 * Company forms (#1841): the database rules.
 *
 * Everyone signed in reads the forms on the list and opens their current file. Only HR and Super Admin change the
 * list, and only through its functions. A new revision keeps the one it replaced. Earlier files, retired forms
 * and the history are for HR and Super Admin. Every change leaves a history line.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { TG_FORMS } from "../../lib/pdf/formCodes.js"

const svc = () => serviceClient()
const made = []
const files = []
const PDF = Buffer.from("%PDF-1.4\n%%EOF")

const rpc = async (who, fn, args) => (await clientFor(who)).rpc(fn, args)
const add = async (over = {}) => {
    const { data, error } = await rpc("hr", "add_company_form", { p_name: `${MARKER} form`, ...over })
    expect(error).toBeNull()
    made.push(data)
    return data
}
const rows = async (who, table, column, id) => (await (await clientFor(who)).from(table).select("*").eq(column, id)).data ?? []
const form = async (who, id) => (await rows(who, "company_forms", "id", id))[0] ?? null
const history = async (id) => (await (await clientFor("hr")).from("company_form_events").select("*").eq("form_id", id).order("created_at")).data
const upload = async (who, path) => {
    const res = await (await clientFor(who)).storage.from("company-forms").upload(path, PDF, { contentType: "application/pdf" })
    if (!res.error) files.push(path)
    return res
}
const newFile = async () => {
    const path = `${ids.hr}/${crypto.randomUUID()}.pdf`
    expect((await upload("hr", path)).error).toBeNull()
    return path
}
const canOpen = async (who, path) => !(await (await clientFor(who)).storage.from("company-forms").createSignedUrl(path, 60)).error

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    if (files.length) await svc().storage.from("company-forms").remove(files)
    if (made.length) {
        await svc().from("system_audit_logs").delete().eq("entity_type", "COMPANY_FORM").in("entity_id", made)
        await svc().from("company_forms").delete().in("id", made)
    }
})

describe("reading the list", () => {
    it("starts with the forms the app prints, with their present codes and departments", async () => {
        const { data } = await (await clientFor("ordinary")).from("company_forms").select("*").not("print_key", "is", null)
        const listed = Object.fromEntries(data.map((f) => [f.print_key, { name: f.name, code: f.code ?? "", revision: f.revision ?? "", department: f.department }]))
        expect(listed).toEqual(TG_FORMS)
    })

    it("is open to every employee, while the history and earlier revisions are not", async () => {
        const id = await add({ p_revision: "1" })
        expect((await rpc("hr", "new_company_form_revision", { p_form_id: id, p_revision: "2" })).error).toBeNull()
        for (const who of ["ordinary", "outsider"]) {
            expect((await form(who, id))?.revision).toBe("2")
            expect(await rows(who, "company_form_revisions", "form_id", id)).toHaveLength(0)
            expect(await rows(who, "company_form_events", "form_id", id)).toHaveLength(0)
        }
        for (const who of ["hr", "superAdmin"]) {
            expect(await rows(who, "company_form_revisions", "form_id", id)).toHaveLength(1)
            expect(await rows(who, "company_form_events", "form_id", id)).toHaveLength(2)
        }
    })
})

describe("changing the list", () => {
    it("is refused to everyone but HR and Super Admin, by the functions and on the tables", async () => {
        const id = await add()
        const calls = [
            ["add_company_form", { p_name: `${MARKER} sneaked` }],
            ["edit_company_form", { p_form_id: id, p_name: `${MARKER} renamed` }],
            ["new_company_form_revision", { p_form_id: id, p_revision: "9" }],
            ["retire_company_form", { p_form_id: id }],
        ]
        for (const who of ["ordinary", "outsider"]) {
            for (const [fn, args] of calls) expect((await rpc(who, fn, args)).error?.code, `${who} ${fn}`).toBe("42501")
        }
        for (const who of ["ordinary", "hr", "superAdmin"]) {
            const table = (await clientFor(who)).from("company_forms")
            expect((await table.update({ name: "direct" }).eq("id", id)).error, `${who} update`).not.toBeNull()
            expect((await (await clientFor(who)).from("company_forms").delete().eq("id", id)).error, `${who} delete`).not.toBeNull()
            expect((await (await clientFor(who)).from("company_forms").insert({ name: `${MARKER} direct` })).error, `${who} insert`).not.toBeNull()
            expect((await (await clientFor(who)).from("company_form_events").delete().eq("form_id", id)).error, `${who} history`).not.toBeNull()
        }
        expect((await form("hr", id)).name).toBe(`${MARKER} form`)
        expect((await rpc("hr", "company_form_log", { p_form_id: id, p_action: "EDITED", p_line: "x", p_changes: {} })).error).not.toBeNull()
    })

    it("by Super Admin too, with blanks kept as not set and a line saying who and what", async () => {
        const id = await add({ p_code: "  ", p_department: "Human resources" })
        expect(await form("ordinary", id)).toMatchObject({ code: null, revision: null, file_path: null })

        const change = { p_form_id: id, p_name: `${MARKER} form`, p_code: "TG-99", p_department: "Human resources" }
        expect((await rpc("superAdmin", "edit_company_form", change)).error).toBeNull()
        // Saving again with nothing changed adds no line.
        expect((await rpc("superAdmin", "edit_company_form", change)).error).toBeNull()

        const lines = await history(id)
        expect(lines.map((l) => l.action)).toEqual(["ADDED", "EDITED"])
        expect(lines[1]).toMatchObject({ actor_id: ids.superAdmin, changes: { code: { from: null, to: "TG-99" } } })
        expect(lines[1].line).toContain("code “Not set” → “TG-99”")
        expect(lines[1].created_at).toBeTruthy()

        const { data: log } = await svc().from("system_audit_logs").select("*").eq("entity_type", "COMPANY_FORM").eq("entity_id", id)
        expect(log).toHaveLength(2)
    })

    it("refuses a form with no name, and a revision with neither file nor number", async () => {
        expect((await rpc("hr", "add_company_form", { p_name: " " })).error?.code).toBe("22023")
        const id = await add()
        expect((await rpc("hr", "new_company_form_revision", { p_form_id: id })).error?.code).toBe("22023")
        expect((await rpc("hr", "new_company_form_revision", { p_form_id: id, p_file_path: "a/b.pdf" })).error?.code).toBe("22023")
    })
})

describe("revisions and files", () => {
    it("a new revision replaces the current file and keeps the earlier one with its dates, for HR only", async () => {
        const first = await newFile()
        const id = await add({ p_revision: "1", p_file_path: first, p_file_name: "one.pdf" })
        expect(await canOpen("ordinary", first)).toBe(true)
        const since = (await form("hr", id)).revision_since

        const second = await newFile()
        expect((await rpc("hr", "new_company_form_revision", { p_form_id: id, p_revision: "2", p_file_path: second, p_file_name: "two.pdf" })).error).toBeNull()

        expect(await form("ordinary", id)).toMatchObject({ revision: "2", file_path: second, file_name: "two.pdf" })
        const [earlier] = await rows("hr", "company_form_revisions", "form_id", id)
        expect(earlier).toMatchObject({ revision: "1", file_path: first, file_name: "one.pdf", used_from: since })
        expect(earlier.used_until).toBeTruthy()

        expect(await canOpen("ordinary", second)).toBe(true)
        expect(await canOpen("ordinary", first)).toBe(false)
        expect(await canOpen("outsider", first)).toBe(false)
        expect(await canOpen("hr", first)).toBe(true)
        expect(await canOpen("superAdmin", first)).toBe(true)
    })

    it("only HR and Super Admin upload, and nobody removes or overwrites a file", async () => {
        expect((await upload("ordinary", `${ids.ordinary}/${crypto.randomUUID()}.pdf`)).error).not.toBeNull()
        const path = await newFile()
        await (await clientFor("hr")).storage.from("company-forms").remove([path])
        expect(await canOpen("hr", path)).toBe(true)
        const overwrite = await (await clientFor("hr")).storage.from("company-forms").upload(path, PDF, { contentType: "application/pdf", upsert: true })
        expect(overwrite.error).not.toBeNull()
    })
})

describe("retiring", () => {
    it("takes the form and its file off the list and keeps its history", async () => {
        const path = await newFile()
        const id = await add({ p_file_path: path, p_file_name: "old.pdf" })
        expect((await rpc("hr", "retire_company_form", { p_form_id: id })).error).toBeNull()

        expect(await form("ordinary", id)).toBeNull()
        expect(await canOpen("ordinary", path)).toBe(false)
        expect((await form("hr", id)).retired_at).toBeTruthy()
        expect(await canOpen("hr", path)).toBe(true)
        expect((await history(id)).map((l) => l.action)).toEqual(["ADDED", "RETIRED"])

        expect((await rpc("hr", "retire_company_form", { p_form_id: id })).error?.code).toBe("22023")
        expect((await rpc("hr", "new_company_form_revision", { p_form_id: id, p_revision: "3" })).error?.code).toBe("22023")
        expect((await rpc("hr", "edit_company_form", { p_form_id: id, p_name: "x" })).error?.code).toBe("22023")
    })
})

describe("retiring a form the app prints (#1843)", () => {
    it("is refused for HR and Super Admin, and the form stays on the list with no new history", async () => {
        const { data: printed } = await svc().from("company_forms").select("id").eq("print_key", "leave").single()
        const before = (await history(printed.id)).length

        for (const who of ["hr", "superAdmin"]) {
            const { error } = await rpc(who, "retire_company_form", { p_form_id: printed.id })
            expect(error?.code, who).toBe("22023")
            expect(error?.message, who).toBe("The app prints this form, so it cannot be retired.")
        }

        expect((await form("ordinary", printed.id))?.retired_at).toBeNull()
        expect(await history(printed.id)).toHaveLength(before)
    })
})
