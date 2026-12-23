/**
 * Negligence Case fixtures (#1909): one won SOR with shares in Sales and Operations, and cases filed on it.
 *
 * dealOwner owns the SOR, support supports, head is its Sales Director (so the head of Sales on it).
 * Operations: Site Lead (the manager position) is logistics; Packer is technical, stageParticipant and warehouse.
 * ipasSigner decides first, warehouse is the second Final Approver and so also has an Operations share.
 */
import { clientFor, ids } from "./cast.js"
import { serviceClient, sql } from "./stack.js"
import { makeSor } from "./rows.js"
import { clearFinalApproval, ok, setFinalApprovers } from "./commission.js"
import { purgeEngine } from "./approvalContract.js"

const svc = () => serviceClient()
export const BUCKET = "negligence-case-files"
export const TYPE = "negligence_case"
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])
const uploaded = []

export const rpc = async (who, name, args = {}) => (await clientFor(who)).rpc(name, args)

/** Today in Manila, moved by `days`: "2026-12-23". */
export const day = (days = 0) => new Date(Date.now() + days * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })

/** Uploads a file as `who` and returns what the filing functions take. */
export async function upload(who, name = "proof.pdf") {
    const path = `${ids[who]}/${crypto.randomUUID()}-${name}`
    const { error } = await (await clientFor(who)).storage.from(BUCKET).upload(path, PDF, { contentType: "application/pdf" })
    if (error) throw new Error(`upload: ${error.message}`)
    uploaded.push(path)
    return { path, name, type: "application/pdf", bytes: PDF.length }
}

export const canOpen = async (who, path) => {
    const { data, error } = await (await clientFor(who)).storage.from(BUCKET).createSignedUrl(path, 60)
    return !error && Boolean(data?.signedUrl)
}

/** Builds it on the commission set-up; `restore` is what useCommissionSetup returned, run by teardown. */
export async function negligenceFixture(restore) {
    await sql().query("delete from public.commission_position_holders")
    const departments = {}
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    const position = async (name, percent, isManager, ...people) => {
        const { id } = await ok(svc().from("commission_positions").insert({ department_id: departments.operations, name, allocation_percent: percent, is_manager: isManager }).select("id").single(), name)
        for (const key of people) await ok(svc().from("commission_position_holders").insert({ position_id: id, employee_id: ids[key] }), key)
    }
    await position("Site Lead", 40, true, "logistics")
    await position("Packer", 60, false, "technical", "stageParticipant", "warehouse")
    await setFinalApprovers("ipasSigner", "warehouse")
    const sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, salesDirectorId: ids.head })
    const setSor = (values) => ok(svc().from("sales_opportunities").update(values).eq("id", sor), "sor")
    await setSor({ project_type: "CP", contract_date: "2026-02-10" })

    /** Files a case (HR about technical in Operations, unless said): `{ data: id, error }`. */
    const file = async ({ by = "hr", department = "operations", about = "technical", level = "moderate", happenedOn = day(-1), description = "Wrong crates went out.", files } = {}) =>
        rpc(by, "commission_file_negligence_case", {
            p_opportunity_id: sor, p_department_id: departments[department], p_employee_id: about && ids[about], p_level: level,
            p_happened_on: happenedOn, p_description: description, p_files: files === undefined ? [await upload(by)] : files,
        })
    const filed = (options) => ok(file(options), "filing")
    const answer = (who, id, text = "The label was wrong when it reached me.", files = null) =>
        rpc(who, "commission_answer_negligence_case", { p_case_id: id, p_answer: text, p_files: files })
    /** As if it had been filed `days` days ago. */
    const agedBy = (id, days) => ok(svc().from("commission_negligence_cases").update({ filed_on: day(-days) }).eq("id", id), "aged")
    /** A case that waits for the first Final Approver. */
    const waiting = async (options) => {
        const id = await filed(options)
        await agedBy(id, 6)
        await ok(svc().rpc("commission_negligence_daily"), "daily")
        return id
    }
    const decide = (who, id, a = "approved", reason = "Both sides read.", extra = {}) =>
        rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: "decide", p_answer: a, p_reason: reason, ...extra })
    const second = (who, id, a = "approved", reason = null) =>
        rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: "second", p_answer: a, p_reason: reason })
    const row = async (id) => (await svc().from("commission_negligence_cases").select("*").eq("id", id).single()).data
    const view = (who, id) => rpc(who, "commission_negligence_case", { p_case_id: id })
    const list = async (who) => ok(rpc(who, "commission_negligence_cases", { p_opportunity_id: sor }), "list")
    const events = async (id) => (await svc().from("commission_negligence_case_events").select("*").eq("case_id", id).order("created_at")).data
    const notices = async (id, type) =>
        (await svc().from("notifications").select("*").eq("reference_id", id).eq("type", type)).data
    /** The decided cases in a department that name this person: what #1910 lowers their share by. */
    const decided = async (department, about) =>
        (await sql().query(
            `select c.id as case_id, c.first_level as level, c.first_reason as reason, c.happened_on::text from public.commission_negligence_cases c
              where c.opportunity_id = $1 and c.department_id = $2 and c.status = 'decided' and public._commission_negligence_names(c.id, $3)`,
            [sor, departments[department], ids[about]])).rows

    const clear = async () => {
        await svc().from("notifications").delete().like("type", "NEGLIGENCE_CASE%")
        await sql().query("delete from public.commission_negligence_cases")
        await purgeEngine(TYPE)
    }
    const teardown = async () => {
        await clear()
        if (uploaded.length) await svc().storage.from(BUCKET).remove(uploaded.splice(0))
        await svc().from("sales_opportunities").delete().eq("id", sor)
        await sql().query("delete from public.commission_position_holders")
        await clearFinalApproval()
        await restore()
        await sql().query("delete from public.commission_change_log")
    }
    return { sor, departments, setSor, file, filed, answer, agedBy, waiting, decide, second, row, view, list, events, notices, decided, clear, teardown }
}
