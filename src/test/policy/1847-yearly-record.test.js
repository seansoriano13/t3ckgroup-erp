/**
 * The yearly record (#1847, spec #1845), against the real database: who may start, see and download one, the
 * history lines, one run per year, the current record surviving a failed run, and each file's rows matching
 * the database for the year in Manila time. Storage and the edge runtime are stood in for here.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { YEARLY_MODULES, buildYearlyModule } from "../../../supabase/functions/_shared/yearlyRecord.ts"
import { makeNextFile } from "../../../supabase/functions/_shared/yearlyRecordRun.ts"

// Years no other fixture creates records in.
const YEAR = 2011
const BUILD_YEAR = 2012

const as = async (who) => clientFor(who)
const svc = () => serviceClient()

/** The service client, with Storage stood in for: it is not this tier's subject. */
function workerDeps({ failOn = null } = {}) {
    const files = new Map()
    const storage = {
        from: () => ({
            upload: async (path, bytes) => {
                if (failOn && path.endsWith(`/${failOn}.xlsx`)) return { error: { message: "disk full" } }
                files.set(path, bytes)
                return { error: null }
            },
            remove: async (paths) => {
                paths.forEach((p) => files.delete(p))
                return { error: null }
            },
        }),
    }
    const real = svc()
    const deps = { admin: { from: (t) => real.from(t), rpc: (f, a) => real.rpc(f, a), storage }, files }
    deps.next = (runId) => makeNextFile(deps, runId)
    return deps
}

/** Finishes a run's PDF stage (#1848) as the job would for a year with no signed forms. */
async function finishPdfs(runId) {
    const job = "33333333-3333-4333-8333-333333333333"
    const real = svc()
    await real.rpc("yearly_record_pdf_claim", { p_job: job })
    for (const form of ["ipas", "s0_evaluations", "tsr", "transmittals", "leave", "overtime", "undertime"]) {
        await real.rpc("yearly_record_pdf_form", { p_run_id: runId, p_job: job, p_form: form, p_name: form, p_expected: 0, p_made: 0, p_failed: [] })
    }
    const { error } = await real.rpc("yearly_record_publish", { p_run_id: runId })
    if (error) throw new Error(error.message)
}

const start = async (year, who = "superAdmin") => (await as(who)).rpc("yearly_record_start", { p_year: year })
const overview = async () => (await (await as("superAdmin")).rpc("yearly_record_overview")).data
const runOf = async (runId) => (await overview()).runs.find((r) => r.id === runId)
const clear = async () => {
    await sql().query("delete from public.yearly_record_runs where year in ($1, $2)", [YEAR, BUILD_YEAR])
}

beforeAll(async () => {
    await ensureCastLoaded()
    await clear()
})
afterAll(clear)

describe("who may make, see and download a yearly record", () => {
    it("lets only a Super Admin start one", async () => {
        for (const who of ["ordinary", "head", "hr", "finance"]) {
            const { error } = await start(YEAR, who)
            expect(error?.message).toMatch(/Only Super Admins/)
        }
        const { error } = await start(YEAR)
        expect(error).toBeNull()
    })

    it("shows the runs, files and history to a Super Admin and to nobody else", async () => {
        for (const table of ["yearly_record_runs", "yearly_record_files", "yearly_record_events"]) {
            expect((await (await as("superAdmin")).from(table).select("id")).data.length).toBeGreaterThan(0)
            expect((await (await as("hr")).from(table).select("id")).data).toEqual([])
        }
        expect((await (await as("hr")).rpc("yearly_record_overview")).error?.message).toMatch(/Only Super Admins/)
    })

    it("lets nobody write the tables or call the worker's functions from the browser", async () => {
        const admin = await as("superAdmin")
        const runs = await admin.from("yearly_record_runs").insert({ year: 2001 }).select()
        expect(runs.error).not.toBeNull()
        const changed = await admin.from("yearly_record_runs").update({ status: "current" }).eq("year", YEAR).select()
        expect(changed.data ?? []).toEqual([])
        const runId = (await overview()).runs.find((r) => r.year === YEAR).id
        for (const [fn, args] of [
            ["yearly_record_claim", { p_run_id: runId }],
            ["yearly_record_publish", { p_run_id: runId }],
            ["yearly_record_fail", { p_run_id: runId, p_file_id: null, p_error: "x" }],
            ["yearly_record_files_removed", { p_paths: ["x"] }],
        ]) {
            expect((await admin.rpc(fn, args)).error).not.toBeNull()
        }
    })

    it("keeps the files in a private bucket with no rule that lets a signed-in person read or sign them", async () => {
        const bucket = await sql().query("select public from storage.buckets where id = 'yearly-records'")
        expect(bucket.rows).toEqual([{ public: false }])
        const rules = await sql().query(
            `select policyname from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and coalesce(qual, '') || coalesce(with_check, '') like '%yearly-records%'`,
        )
        expect(rules.rows).toEqual([])
    })
})

describe("making a record", () => {
    beforeAll(clear)

    it("has one run per year at a time", async () => {
        expect((await start(YEAR)).error).toBeNull()
        expect((await start(YEAR)).error?.message).toMatch(/already being made/)
    })

    it("lists the same files the worker builds", async () => {
        const run = (await overview()).runs.find((r) => r.year === YEAR)
        expect(run.files.map((f) => f.name)).toEqual(YEARLY_MODULES.map((m) => m.name))
        const { rows } = await sql().query("select module from public.yearly_record_files where run_id = $1 order by position", [run.id])
        expect(rows.map((r) => r.module)).toEqual(YEARLY_MODULES.map((m) => m.key))
    })

    it("calls a run with no sign of life stopped, and lets it be made again", async () => {
        const before = (await overview()).runs.find((r) => r.year === YEAR)
        expect(before.stalled).toBe(false)
        await sql().query("update public.yearly_record_runs set heartbeat_at = now() - interval '6 minutes' where id = $1", [before.id])
        expect((await runOf(before.id)).stalled).toBe(true)

        const { data: again, error } = await start(YEAR)
        expect(error).toBeNull()
        expect(again).not.toBe(before.id)
        expect(await runOf(before.id)).toMatchObject({ status: "failed", failed_file: "SORs", error: "Stopped part way." })
    })

    it("makes every file, becomes the current record, and leaves history lines", async () => {
        const runId = (await overview()).runs.find((r) => r.year === YEAR && r.status === "running").id
        const deps = workerDeps()
        await makeNextFile(deps, runId)
        expect(await runOf(runId)).toMatchObject({ status: "running", stage: "pdfs" })
        await finishPdfs(runId)

        const run = await runOf(runId)
        expect(run.status).toBe("current")
        expect(run.files.every((f) => f.status === "done")).toBe(true)
        expect(deps.files.size).toBe(YEARLY_MODULES.length)

        const events = (await overview()).events.filter((e) => e.year === YEAR)
        expect(events[0]).toMatchObject({ action: "finished", detail: `The ${YEAR} record is ready.`, actor: "Super Admin" })
        expect(events.some((e) => e.detail === `Started making the ${YEAR} record.`)).toBe(true)
    })

    it("gives a Super Admin the files to download, writing who downloaded what", async () => {
        const run = (await overview()).runs.find((r) => r.year === YEAR && r.status === "current")
        const admin = await as("superAdmin")

        const one = await admin.rpc("yearly_record_download", { p_run_id: run.id, p_file_id: run.files[0].id })
        expect(one.data).toEqual([{ file_id: run.files[0].id, year: YEAR, name: "SORs", path: `${run.id}/sors.xlsx` }])
        const all = await admin.rpc("yearly_record_download", { p_run_id: run.id })
        expect(all.data).toHaveLength(YEARLY_MODULES.length)

        const refused = await (await as("hr")).rpc("yearly_record_download", { p_run_id: run.id })
        expect(refused.error?.message).toMatch(/Only Super Admins/)

        const lines = (await overview()).events.filter((e) => e.year === YEAR && e.action === "downloaded")
        expect(lines.map((e) => e.detail).sort()).toEqual([
            `Downloaded all files of the ${YEAR} record.`,
            `Downloaded the SORs file of the ${YEAR} record.`,
        ])
        const { rows } = await sql().query(
            "select distinct actor_id from public.yearly_record_events where year = $1 and action = 'downloaded'",
            [YEAR],
        )
        expect(rows).toEqual([{ actor_id: ids.superAdmin }])
    })

    it("names the file that failed and leaves the current record alone", async () => {
        const current = (await overview()).runs.find((r) => r.year === YEAR && r.status === "current")
        const { data: runId } = await start(YEAR)
        const deps = workerDeps({ failOn: "canvasses" })
        await makeNextFile(deps, runId)

        expect(await runOf(runId)).toMatchObject({ status: "failed", failed_file: "Canvasses", error: "disk full" })
        expect((await runOf(current.id)).status).toBe("current")
        expect(deps.files.size).toBe(0)
        expect((await overview()).events[0].detail).toBe(`Making the ${YEAR} record failed at the Canvasses file.`)
        const still = await (await as("superAdmin")).rpc("yearly_record_download", { p_run_id: current.id })
        expect(still.data).toHaveLength(YEARLY_MODULES.length)
    })

    it("replaces the current record only when the new set is complete", async () => {
        const old = (await overview()).runs.find((r) => r.year === YEAR && r.status === "current")
        const { data: runId } = await start(YEAR)
        const deps = workerDeps()
        const step = { ...deps, next: async () => {} }
        await makeNextFile(step, runId)
        expect((await runOf(old.id)).status).toBe("current")

        await makeNextFile(deps, runId)
        expect((await runOf(old.id)).status).toBe("current")
        await finishPdfs(runId)
        expect((await runOf(runId)).status).toBe("current")
        expect(await runOf(old.id)).toBeUndefined()
        const gone = await (await as("superAdmin")).rpc("yearly_record_download", { p_run_id: old.id })
        expect(gone.error?.message).toMatch(/replaced/)
    })

    it("lists a file's path before the upload, and removes an upload of a run that stopped meanwhile", async () => {
        const { data: runId } = await start(YEAR)
        const deps = workerDeps()
        const bucket = deps.admin.storage.from()
        const file = async () =>
            (await sql().query("select status, path, removed_at from public.yearly_record_files where run_id = $1 and module = 'sors'", [runId])).rows[0]
        let atUpload
        deps.admin.storage = {
            from: () => ({
                ...bucket,
                upload: async (path, bytes) => {
                    atUpload = await file()
                    await sql().query("update public.yearly_record_runs set status = 'failed' where id = $1", [runId])
                    return bucket.upload(path, bytes)
                },
            }),
        }
        await makeNextFile(deps, runId)

        expect(atUpload).toMatchObject({ status: "working", path: `${runId}/sors.xlsx` })
        expect(deps.files.size).toBe(0)
        expect((await file()).removed_at).not.toBeNull()
        const refused = await (await as("superAdmin")).rpc("yearly_record_download", { p_run_id: runId })
        expect(refused.error).not.toBeNull()
    })
})

describe("what the files hold, read from the real tables", () => {
    const tasks = []
    let sorId

    beforeAll(async () => {
        const insert = async (table, row) => {
            const { data, error } = await svc().from(table).insert(row).select("id")
            if (error) throw new Error(`${table}: ${error.message}`)
            return data[0].id
        }
        // More than one page of Tasks, and one on each side of both ends of the Manila year.
        const many = Array.from({ length: 1005 }, (_, i) => ({
            task_description: `yearly fixture ${i}`,
            logged_by: ids.ordinary,
            status: "INCOMPLETE",
            created_at: `${BUILD_YEAR}-06-01T00:00:00Z`,
        }))
        const edges = [
            ["before the year", `${BUILD_YEAR - 1}-12-31T15:59:59Z`],
            ["first second", `${BUILD_YEAR - 1}-12-31T16:00:00Z`],
            ["last second", `${BUILD_YEAR}-12-31T15:59:59Z`],
            ["after the year", `${BUILD_YEAR}-12-31T16:00:00Z`],
        ].map(([task_description, created_at]) => ({ task_description, created_at, logged_by: ids.ordinary, status: "INCOMPLETE" }))
        const { data, error } = await svc().from("tasks").insert([...many, ...edges]).select("id")
        if (error) throw error
        tasks.push(...data.map((r) => r.id))

        sorId = await insert("sales_opportunities", {
            created_at: `${BUILD_YEAR}-03-01T00:00:00Z`,
            registration_date: `${BUILD_YEAR}-03-01`,
            registered_by: ids.dealOwner,
            lead_source: "OTHER",
            client_name: "=Client",
            project_title: "Yearly fixture",
            project_type: "SSP",
            expected_value: 10,
            status: "LEAD",
        })
        await insert("sales_opportunity_items", { opportunity_id: sorId, product_name: "Item", quantity: 1, unit_price: 2 })
    })

    afterAll(async () => {
        await sql().query("delete from public.tasks where id = any($1)", [tasks])
        if (sorId) await sql().query("delete from public.sales_opportunities where id = $1", [sorId])
    })

    it("reads every file from the schema as it is", async () => {
        for (const { key } of YEARLY_MODULES) {
            const { sheets } = await buildYearlyModule(svc(), key, BUILD_YEAR)
            expect(sheets.length).toBeGreaterThan(0)
        }
    })

    it("holds the rows the database counts for the year in Manila time, past the 1,000-row page", async () => {
        const { sheets, counts } = await buildYearlyModule(svc(), "tasks", BUILD_YEAR)
        const { rows } = await sql().query(
            `select count(*)::int as n from public.tasks
              where extract(year from created_at at time zone 'Asia/Manila') = $1 and status is distinct from 'DELETED'`,
            [BUILD_YEAR],
        )
        expect(rows[0].n).toBe(1007)
        expect(counts).toEqual({ Tasks: 1007 })
        const at = sheets[0].header.indexOf("Task description")
        const described = new Set(sheets[0].rows.map((r) => r[at]))
        expect(described.has("first second")).toBe(true)
        expect(described.has("last second")).toBe(true)
        expect(described.has("before the year")).toBe(false)
        expect(described.has("after the year")).toBe(false)
    })

    it("names people and puts an SOR's items in its file", async () => {
        const { sheets, counts } = await buildYearlyModule(svc(), "sors", BUILD_YEAR)
        expect(counts).toEqual({ SORs: 1, Items: 1 })
        const [sors] = sheets
        const cell = (heading) => sors.rows[0][sors.header.indexOf(heading)]
        expect(cell("Registered by")).toBe("Deal Owner")
        expect(cell("Client")).toBe("=Client")
        expect(cell("Stage")).toBe("Lead")
    })
})
