/**
 * The PDF stage of the yearly record (#1848), against the real database: what the job's key may read to
 * print a form (and that nobody else's reads change), which records count as signed in a Manila year, one
 * job per run, the per-form results, and what stops a run.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { seedYearlyForms, purgeYearlyForms, changePastTriggers } from "./support/yearlyRecord.js"
import { getRecordNumber } from "../../lib/pdf/formViewModel.js"

// Years no other fixture creates records in.
const YEAR = 2013
const RUN_YEAR = 2014

const svc = () => serviceClient()
const as = async (who) => clientFor(who)
let seed

beforeAll(async () => {
    await ensureCastLoaded()
    await sql().query("delete from public.yearly_record_runs where year in ($1, $2)", [YEAR, RUN_YEAR])
    seed = await seedYearlyForms(YEAR, { signer: ids.superAdmin, maker: ids.dealOwner, employee: ids.outsider })
})
afterAll(async () => {
    await purgeYearlyForms(seed)
    await sql().query("delete from public.yearly_record_runs where year in ($1, $2)", [YEAR, RUN_YEAR])
})

/** Each read a print makes that the database gated, and whether its answer holds anything. */
const READS = [
    ["ipas_sor_headers", () => ({ p_ipas_ids: [seed.ipasId] }), (d) => d?.length > 0],
    ["ipas_landed_cost", () => ({ p_ipas_id: seed.ipasId }), (d) => d !== null],
    ["ipas_can_read_bank_details", () => ({}), (d) => d === true],
    ["transmittal_line_refs", () => ({ p_transmittal_id: seed.slipId }), (d) => d?.length > 0],
    ["costing_matrix_read", () => ({ p_opportunity_id: seed.sorId }), (d) => d !== null],
    ["costing_matrix_header", () => ({ p_opportunity_id: seed.sorId }), (d) => d !== null],
    ["costing_component_purchases", () => ({ p_opportunity_id: seed.sorId }), (d) => d?.length > 0],
    ["costing_landed_costs", () => ({ p_opportunity_id: seed.sorId }), (d) => d?.length > 0],
    ["canvass_po_suppliers", () => ({ p_opportunity_id: seed.sorId }), (d) => d?.length > 0],
]

describe("what the job's key reads to print a form", () => {
    it.each(READS)("%s gives the job what a Super Admin gets", async (fn, args, holds) => {
        const job = await svc().rpc(fn, args())
        expect(job.error).toBeNull()
        expect(holds(job.data)).toBe(true)

        const admin = await (await as("superAdmin")).rpc(fn, args())
        expect(admin.error).toBeNull()
        // The write bands are about editing: the job holds none.
        const bare = (d) => (fn === "costing_matrix_read" ? { ...d, bands: [] } : d)
        expect(bare(job.data)).toEqual(bare(admin.data))
    })

    it("reads the whole S0 Evaluation: the money tier, with the Bid Decision", async () => {
        const { data } = await svc().rpc("costing_matrix_read", { p_opportunity_id: seed.sorId })
        expect(data).toMatchObject({ tier: "closed_book", bid_visible: true, bands: [] })
    })

    it.each(READS)("%s still gives an ordinary employee nothing", async (fn, args, holds) => {
        const { data, error } = await (await as("ordinary")).rpc(fn, args())
        if (error) expect(error.code).toBe("42501")
        else expect(holds(data)).toBe(false)
    })
})

/** The job's list for a form, as the database gives it. */
const list = async (form, year = YEAR) => {
    const { data, error } = await svc().rpc("yearly_record_pdf_records", { p_form: form, p_year: year })
    if (error) throw new Error(error.message)
    return data
}

describe("which records get a PDF", () => {
    it("lists the signed record of each form, by the number it prints", async () => {
        expect(await list("ipas")).toEqual([{ id: seed.ipasId, number: seed.ipasNumber }])
        expect(await list("s0_evaluations")).toEqual([{ id: seed.sorId, number: `S0${YEAR}1` }])
        expect(await list("tsr")).toEqual([{ id: seed.slipId, number: seed.slipNumber }])
        expect(await list("transmittals")).toEqual([{ id: seed.slipId, number: seed.slipNumber }])
    })

    it("prints one PDF for a leave filed over several days, with all its days", async () => {
        const [leave, ...rest] = await list("leave")
        expect(rest).toEqual([])
        const first = { id: seed.leaveIds[0], type: "SIL", created_at: `${YEAR}-03-02T02:00:00Z` }
        expect(leave).toMatchObject({ id: seed.leaveGroup, number: getRecordNumber(first), table: "sil_leaves" })
        expect(leave.rows.sort()).toEqual([...seed.leaveIds].sort())
    })

    it("numbers overtime and undertime as their forms do", async () => {
        const row = (id, type) => getRecordNumber({ id, type, created_at: `${YEAR}-03-02T02:00:00Z` })
        expect(await list("overtime")).toEqual([{ id: seed.overtimeId, number: row(seed.overtimeId, "OVERTIME"), table: "overtime_requests", rows: [seed.overtimeId] }])
        expect(await list("undertime")).toEqual([{ id: seed.undertimeId, number: row(seed.undertimeId, "UNDERTIME"), table: "undertime_requests", rows: [seed.undertimeId] }])
    })

    it("goes by the created date in Manila", async () => {
        const move = (value) => changePastTriggers("update public.ipas set created_at = $2 where id = $1", [seed.ipasId, value])
        await move(`${YEAR - 1}-12-31T16:00:00Z`)
        expect(await list("ipas")).toHaveLength(1)
        await move(`${YEAR - 1}-12-31T15:59:59Z`)
        expect(await list("ipas")).toEqual([])
        await move(`${YEAR}-03-02T02:00:00Z`)
    })

    it.each([
        ["ipas", "update public.ipas set state = 'open' where id = $1", "update public.ipas set state = 'filed' where id = $1", "ipasId"],
        ["s0_evaluations", "update public.costing_signoffs set cleared_at = now(), cleared_reason = 'x' where matrix_id = $1", "update public.costing_signoffs set cleared_at = null, cleared_reason = null where matrix_id = $1", "matrixId"],
        ["s0_evaluations", "update public.sales_opportunities set is_scratch = true where id = $1", "update public.sales_opportunities set is_scratch = false where id = $1", "sorId"],
        ["s0_evaluations", "update public.sales_opportunities set is_deleted = true where id = $1", "update public.sales_opportunities set is_deleted = false where id = $1", "sorId"],
        ["transmittals", "update public.transmittals set state = 'awaiting_check' where id = $1", "update public.transmittals set state = 'closed' where id = $1", "slipId"],
        ["tsr", "update public.transmittals set state = 'cancelled', cancelled_at = now(), cancel_reason = 'x' where id = $1", "update public.transmittals set state = 'closed', cancelled_at = null, cancel_reason = null where id = $1", "slipId"],
        ["overtime", "update public.overtime_requests set status = 'PENDING' where id = $1", "update public.overtime_requests set status = 'APPROVED_PAID' where id = $1", "overtimeId"],
        ["undertime", "update public.undertime_requests set status = 'REJECTED' where id = $1", "update public.undertime_requests set status = 'APPROVED' where id = $1", "undertimeId"],
    ])("leaves out a %s record that is not signed or is left out of the Excel file", async (form, off, on, key) => {
        await changePastTriggers(off, [seed[key]])
        expect(await list(form)).toEqual([])
        await changePastTriggers(on, [seed[key]])
        expect(await list(form)).toHaveLength(1)
    })

    it("is for the job only", async () => {
        const { error } = await (await as("superAdmin")).rpc("yearly_record_pdf_records", { p_form: "ipas", p_year: YEAR })
        expect(error).not.toBeNull()
    })
})

const FORMS = [
    ["ipas", "IPAS"], ["s0_evaluations", "S0 Evaluations"], ["tsr", "Technical Service Reports"],
    ["transmittals", "Transmittals"], ["leave", "Leave"], ["overtime", "Overtime"], ["undertime", "Undertime"],
]

const call = async (fn, args) => {
    const { data, error } = await svc().rpc(fn, args)
    if (error) throw new Error(error.message)
    return data
}
const overview = async () => (await (await as("superAdmin")).rpc("yearly_record_overview")).data
const runOf = async (runId) => (await overview()).runs.find((r) => r.id === runId)
const start = async () => (await (await as("superAdmin")).rpc("yearly_record_start", { p_year: RUN_YEAR }))
const age = (runId, interval) => sql().query(`update public.yearly_record_runs set heartbeat_at = now() - interval '${interval}' where id = $1`, [runId])

/** A run whose Excel files are made, waiting for the job. */
async function waitingRun() {
    const { data: runId, error } = await start()
    if (error) throw new Error(error.message)
    for (;;) {
        const [claim] = await call("yearly_record_claim", { p_run_id: runId })
        if (!claim) break
        await call("yearly_record_file_done", { p_file_id: claim.file_id, p_path: `${runId}/${claim.module}.xlsx`, p_row_counts: {}, p_bytes: 1 })
    }
    await call("yearly_record_excel_done", { p_run_id: runId })
    return runId
}
const record = (runId, job, [form, name], { expected = 0, made = 0, failed = [] } = {}) =>
    svc().rpc("yearly_record_pdf_form", { p_run_id: runId, p_job: job, p_form: form, p_name: name, p_expected: expected, p_made: made, p_failed: failed })

describe("the PDF stage of a run", () => {
    const job = "11111111-1111-4111-8111-111111111111"
    const other = "22222222-2222-4222-8222-222222222222"

    it("waits for the job once the Excel files are made", async () => {
        const runId = await waitingRun()
        expect(await runOf(runId)).toMatchObject({ status: "running", stage: "pdfs", waiting: true, stalled: false, forms: [] })
        expect(await call("yearly_record_pdf_waiting", {})).toBeGreaterThanOrEqual(1)
    })

    it("cannot become the current record before the PDFs are made", async () => {
        const runId = (await overview()).runs.find((r) => r.year === RUN_YEAR && r.status === "running").id
        const early = await svc().rpc("yearly_record_publish", { p_run_id: runId })
        expect(early.error?.message).toMatch(/not finished/)
    })

    it("gives a run to one job only", async () => {
        const runId = (await overview()).runs.find((r) => r.year === RUN_YEAR && r.status === "running").id
        const [mine] = await call("yearly_record_pdf_claim", { p_job: job })
        expect(mine).toEqual({ run_id: runId, year: RUN_YEAR })
        expect(await call("yearly_record_pdf_claim", { p_job: other })).toEqual([])
        expect(await call("yearly_record_pdf_beat", { p_run_id: runId, p_job: job })).toBe(true)
        expect(await call("yearly_record_pdf_beat", { p_run_id: runId, p_job: other })).toBe(false)
        expect((await record(runId, other, FORMS[0])).error?.message).toMatch(/not this job/)
    })

    it("gives waiting for the job three hours, and a silent job fifteen minutes", async () => {
        const runId = (await overview()).runs.find((r) => r.year === RUN_YEAR && r.status === "running").id
        await age(runId, "14 minutes")
        expect((await runOf(runId)).stalled).toBe(false)
        expect((await start()).error?.message).toMatch(/already being made/)
        await age(runId, "16 minutes")
        expect((await runOf(runId)).stalled).toBe(true)

        await sql().query("update public.yearly_record_runs set pdf_job = null where id = $1", [runId])
        expect((await runOf(runId)).stalled).toBe(false)
        await age(runId, "181 minutes")
        expect((await runOf(runId)).stalled).toBe(true)

        const next = await waitingRun()
        expect(await runOf(runId)).toMatchObject({ status: "failed", failed_file: "PDFs" })
        expect((await record(runId, job, FORMS[0])).error?.message).toMatch(/not this job/)
        expect((await runOf(next)).status).toBe("running")
    })

    it("keeps each form's count and failed numbers, lists the zips, and then becomes current", async () => {
        const [{ run_id: runId }] = await call("yearly_record_pdf_claim", { p_job: job })
        const short = await record(runId, job, FORMS[0], { expected: 3, made: 1, failed: ["1"] })
        expect(short.error).not.toBeNull()

        const fileId = await call("yearly_record_pdf_part", { p_run_id: runId, p_job: job, p_module: "pdf_ipas_1", p_name: "IPAS PDFs", p_position: 101, p_path: `${runId}/pdf_ipas_1.zip` })
        await call("yearly_record_pdf_part_done", { p_file_id: fileId, p_job: job, p_count: 1, p_bytes: 99 })
        expect((await record(runId, job, FORMS[0], { expected: 3, made: 1, failed: ["7", "9"] })).error).toBeNull()
        for (const form of FORMS.slice(1)) expect((await record(runId, job, form)).error).toBeNull()
        await call("yearly_record_publish", { p_run_id: runId })

        const run = await runOf(runId)
        expect(run.status).toBe("current")
        expect(run.forms.map((f) => f.name)).toEqual(FORMS.map(([, name]) => name))
        expect(run.forms[0]).toEqual({ form: "ipas", name: "IPAS", expected: 3, made: 1, failed: ["7", "9"] })
        expect(run.files.at(-1)).toMatchObject({ name: "IPAS PDFs", status: "done", row_counts: { PDFs: 1 }, bytes: 99 })
        const events = (await overview()).events
        expect(events[0].detail).toBe(`The ${RUN_YEAR} record is ready. 2 PDFs could not be made.`)

        const { data: files } = await (await as("superAdmin")).rpc("yearly_record_download", { p_run_id: runId })
        expect(files.at(-1)).toMatchObject({ name: "IPAS PDFs", path: `${runId}/pdf_ipas_1.zip` })
        expect((await (await as("hr")).from("yearly_record_pdf_forms").select("form")).data).toEqual([])
        expect((await (await as("superAdmin")).from("yearly_record_pdf_forms").select("form")).data.length).toBeGreaterThanOrEqual(FORMS.length)
    })

    it("fails the run when the stage cannot run, and keeps the last good record", async () => {
        const good = (await overview()).runs.find((r) => r.year === RUN_YEAR && r.status === "current")
        const runId = await waitingRun()
        await call("yearly_record_pdf_claim", { p_job: job })
        await call("yearly_record_fail", { p_run_id: runId, p_file_id: null, p_error: "The browser did not start." })

        expect(await runOf(runId)).toMatchObject({ status: "failed", failed_file: "PDFs", error: "The browser did not start." })
        expect((await runOf(good.id)).status).toBe("current")
        expect((await overview()).events[0].detail).toBe(`Making the ${RUN_YEAR} record failed at the PDFs.`)
    })

    it("lets nobody but the job work on a run", async () => {
        const admin = await as("superAdmin")
        for (const [fn, args] of [
            ["yearly_record_excel_done", { p_run_id: job }],
            ["yearly_record_pdf_waiting", {}],
            ["yearly_record_pdf_claim", { p_job: job }],
            ["yearly_record_pdf_beat", { p_run_id: job, p_job: job }],
            ["yearly_record_pdf_part", { p_run_id: job, p_job: job, p_module: "x", p_name: "x", p_position: 1, p_path: "x" }],
            ["yearly_record_pdf_part_done", { p_file_id: job, p_job: job, p_count: 1, p_bytes: 1 }],
            ["yearly_record_pdf_form", { p_run_id: job, p_job: job, p_form: "ipas", p_name: "x", p_expected: 0, p_made: 0, p_failed: [] }],
        ]) {
            expect((await admin.rpc(fn, args)).error).not.toBeNull()
        }
    })
})
