/**
 * Releases by the PO date with a Collection Cut-off (#1899, ADR 0066): the joining rule on each side of
 * every limit, moving a Draft's cut-off, the catch-up's own rule, and which release an SOR waits for.
 *
 * Years from 2028 on, so nothing depends on the day the test runs. checkByTwo is on the Commission
 * Management list; finance reads everything and changes nothing.
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"

const MIGRATION = "supabase/migrations/20270203100000_1899_commission_po_date_cutoff.sql"
const svc = () => serviceClient()
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]

let restore
const made = []

const call = async (key, fn, args) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const make = (kind, year = null) => done(call("superAdmin", "commission_create_release", { p_kind: kind, p_year: year }))
const approve = (id) => sql().query("update public.commission_releases set status = 'approved' where id = $1", [id])
const release = (id) => done(call("superAdmin", "commission_release", { p_release_id: id }))
const setCutoff = (key, id, cutoff) => call(key, "commission_set_release_cutoff", { p_release_id: id, p_cutoff: cutoff })
const tick = (condition, sorId, collectedOn) =>
    call("superAdmin", "commission_tick_condition", {
        p_opportunity_id: sorId, p_condition: condition, p_collected_on: condition === "full_collection" ? collectedOn : null,
    })
const on = async (releaseId, sorId) =>
    (await ok(svc().from("commission_release_lines").select("status").eq("release_id", releaseId).eq("opportunity_id", sorId).maybeSingle(), "line"))?.status
const events = async (releaseId, action) =>
    (await sql().query("select opportunity_id, detail, reason, actor_id from public.commission_release_events where release_id = $1 and action = $2 order by created_at", [releaseId, action])).rows
const rowOf = async (sorId, key = "superAdmin") =>
    (await done(call(key, "commission_release_readiness", {}))).rows.find((r) => r.opportunityId === sorId)

async function sor(contractDate) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: contractDate }).eq("id", id), "sor")
    return id
}
/** An SOR with every tick: signed on the first day, paid on the second. */
async function readySor(contractDate, collectedOn) {
    const id = await sor(contractDate)
    for (const c of TICKS) await done(tick(c, id, collectedOn))
    return id
}
const clear = async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
})
beforeEach(clear)
afterAll(async () => {
    await clear()
    await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
})

describe("the Commission Cycle of a day", () => {
    it.each([
        ["2028-03-31", "2027-10-01", "2028-03-31", "may", 2028, "2028-04-30"],
        ["2028-04-01", "2028-04-01", "2028-09-30", "november", 2028, "2028-10-31"],
        ["2028-09-30", "2028-04-01", "2028-09-30", "november", 2028, "2028-10-31"],
        ["2028-10-01", "2028-10-01", "2029-03-31", "may", 2029, "2029-04-30"],
        ["2028-12-31", "2028-10-01", "2029-03-31", "may", 2029, "2029-04-30"],
        ["2029-01-01", "2028-10-01", "2029-03-31", "may", 2029, "2029-04-30"],
    ])("%s", async (day, start, end, kind, year, cutoff) => {
        const { rows } = await sql().query(
            "select cycle_start::text, cycle_end::text, release_kind, release_year, usual_cutoff::text from public._commission_cycle($1::date)", [day])
        expect(rows).toEqual([{ cycle_start: start, cycle_end: end, release_kind: kind, release_year: year, usual_cutoff: cutoff }])
    })

    it("has none without a day", async () => {
        expect((await sql().query("select * from public._commission_cycle(null)")).rows).toEqual([])
    })
})

describe("joining", () => {
    // [kind, contract date, collected on, joins]
    const CASES = [
        ["may", "2027-12-10", "2028-04-15", true],
        ["may", "2027-12-10", "2028-05-01", false],
        ["may", "2028-03-31", "2028-04-30", true],
        ["may", "2028-04-01", "2028-04-30", false],
        ["may", "2027-08-20", "2028-04-30", true],
        ["november", "2028-09-30", "2028-10-31", true],
        ["november", "2028-10-01", "2028-10-31", false],
        ["november", "2028-09-30", "2028-11-01", false],
    ]

    it("goes by both dates when the release is made", async () => {
        for (const kind of ["may", "november"]) {
            const cases = CASES.filter((c) => c[0] === kind)
            const sors = []
            for (const [, contract, collected] of cases) sors.push(await readySor(contract, collected))
            const id = await make(kind, 2028)
            for (const [i, c] of cases.entries()) expect(await on(id, sors[i]), c.join(" ")).toBe(c[3] ? "in_release" : undefined)
            await clear()
        }
    })

    it("goes by both dates when the SOR becomes ready on a Draft", async () => {
        for (const kind of ["may", "november"]) {
            const id = await make(kind, 2028)
            for (const c of CASES.filter((x) => x[0] === kind)) {
                expect(await on(id, await readySor(c[1], c[2])), c.join(" ")).toBe(c[3] ? "in_release" : undefined)
            }
            await clear()
        }
    })

    it("puts what May could not take on November, and nothing on both", async () => {
        const inTime = await readySor("2027-12-10", "2028-04-15")
        const paidInMay = await readySor("2027-12-10", "2028-05-02")
        const signedInApril = await readySor("2028-04-05", "2028-04-20")
        const may = await make("may", 2028)
        await approve(may)
        const november = await make("november", 2028)
        expect([await on(may, inTime), await on(may, paidInMay), await on(may, signedInApril)]).toEqual(["in_release", undefined, undefined])
        expect([await on(november, inTime), await on(november, paidInMay), await on(november, signedInApril)]).toEqual([undefined, "in_release", "in_release"])
        const { rows } = await sql().query("select opportunity_id from public.commission_release_lines where status = 'in_release' group by 1 having count(*) > 1")
        expect(rows).toEqual([])
    })

    it("leaves the Draft when its Contract Date moves past the cycle, and comes back", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-03-31", "2028-04-10")
        const move = (day) => ok(svc().from("sales_opportunities").update({ contract_date: day }).eq("id", sorId), "move")
        await move("2028-04-01")
        expect(await on(id, sorId)).toBe("removed")
        await move("2028-03-31")
        expect(await on(id, sorId)).toBe("in_release")
    })

    it("lets a line paid after the cycle, but by the cut-off, be approved", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-03-31", "2028-04-30")
        const line = (await release(id)).lines.find((l) => l.opportunityId === sorId)
        await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: line.id, p_step: "approve", p_answer: "approved" }))
        expect((await release(id)).approvedCount).toBe(1)
    })

    it("keeps the catch-up's own rule: collected by the end of 2026, whatever the Contract Date", async () => {
        const inTime = await readySor("2026-02-10", "2026-12-31")
        const signedAfter = await readySor("2027-01-15", "2026-12-31")
        const late = await readySor("2026-02-10", "2027-01-01")
        const id = await make("catch_up")
        expect([await on(id, inTime), await on(id, signedAfter), await on(id, late)]).toEqual(["in_release", "in_release", undefined])
    })
})

describe("moving a Draft's cut-off", () => {
    it("adds and removes lines at once, with history", async () => {
        const id = await make("may", 2028)
        const steady = await readySor("2028-01-10", "2028-04-10")
        const last = await readySor("2028-01-10", "2028-04-30")
        const next = await readySor("2028-01-10", "2028-05-01")
        const afterNext = await readySor("2028-01-10", "2028-05-02")
        const nextCycle = await readySor("2028-04-01", "2028-05-01")
        const state = async () => Promise.all([steady, last, next, afterNext, nextCycle].map((s) => on(id, s)))

        await done(setCutoff("checkByTwo", id, "2028-05-01"))
        expect(await state()).toEqual(["in_release", "in_release", "in_release", undefined, undefined])
        expect((await events(id, "joined")).filter((e) => e.opportunity_id === next)).toMatchObject([{ actor_id: ids.checkByTwo }])

        await done(setCutoff("superAdmin", id, "2028-04-29"))
        expect(await state()).toEqual(["in_release", "removed", "removed", undefined, undefined])
        const left = await events(id, "left")
        expect(left.map((e) => e.opportunity_id).sort()).toEqual([last, next].sort())
        for (const e of left) expect(e).toMatchObject({ reason: "The cut-off changed from May 1, 2028 to Apr 29, 2028.", actor_id: ids.superAdmin })

        expect(await events(id, "cutoff_changed")).toMatchObject([
            { detail: { oldCutoff: "2028-04-30", newCutoff: "2028-05-01" }, actor_id: ids.checkByTwo },
            { detail: { oldCutoff: "2028-05-01", newCutoff: "2028-04-29" }, actor_id: ids.superAdmin },
        ])
        const shown = await release(id)
        expect(shown).toMatchObject({ coverageEnd: "2028-03-31", collectionCutoff: "2028-04-29" })
        expect(shown.cutoffChanges).toMatchObject([
            { from: "2028-04-30", to: "2028-05-01", by: { id: ids.checkByTwo } },
            { from: "2028-05-01", to: "2028-04-29", by: { id: ids.superAdmin } },
        ])
        expect(shown.cutoffChanges[0].at).toBeTruthy()
    })

    it("writes nothing when the date is the same", async () => {
        const id = await make("may", 2028)
        await done(setCutoff("superAdmin", id, "2028-04-30"))
        expect(await events(id, "cutoff_changed")).toEqual([])
    })

    it("leaves a held-back line where it is", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-01-10", "2028-04-20")
        const line = (await release(id)).lines.find((l) => l.opportunityId === sorId)
        await done(call("superAdmin", "commission_set_line_aside", { p_line_id: line.id, p_how: "held_back", p_reason: "Papers" }))
        await done(setCutoff("superAdmin", id, "2028-04-15"))
        await done(setCutoff("superAdmin", id, "2028-04-30"))
        expect(await on(id, sorId)).toBe("held_back")
    })

    it("clears the approval of a line that leaves", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-01-10", "2028-04-20")
        const line = (await release(id)).lines.find((l) => l.opportunityId === sorId)
        await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: line.id, p_step: "approve", p_answer: "approved" }))
        await done(setCutoff("superAdmin", id, "2028-04-19"))
        expect(await on(id, sorId)).toBe("removed")
        expect(await events(id, "approval_cleared")).toHaveLength(1)
    })

    it("may go down to the last day of the cycle and no further", async () => {
        const id = await make("may", 2028)
        expect((await setCutoff("superAdmin", id, "2028-03-30")).error?.code).toBe("22023")
        expect((await setCutoff("superAdmin", id, null)).error?.code).toBe("22023")
        expect((await setCutoff("superAdmin", id, "2028-03-31")).error).toBeNull()
    })

    it("is for a Super Admin or the Commission Management list", async () => {
        const id = await make("may", 2028)
        for (const key of ["ordinary", "dealOwner", "head", "hr", "finance", "logistics"]) {
            expect((await setCutoff(key, id, "2028-05-05")).error?.code, key).toBe("42501")
        }
        expect((await anonymousClient().rpc("commission_set_release_cutoff", { p_release_id: id, p_cutoff: "2028-05-05" })).error).not.toBeNull()
        expect((await release(id)).collectionCutoff).toBe("2028-04-30")
    })

    it("is refused once Approved, by the function and by the table", async () => {
        const id = await make("may", 2028)
        await approve(id)
        expect((await setCutoff("superAdmin", id, "2028-05-05")).error?.code).toBe("AP409")
        await expect(sql().query("update public.commission_releases set collection_cutoff = '2028-05-05' where id = $1", [id])).rejects.toMatchObject({ code: "AP409" })
    })

    it("is refused on the catch-up, whose date is fixed, and on a release that is not there", async () => {
        expect((await setCutoff("superAdmin", await make("catch_up"), "2027-01-31")).error?.code).toBe("22023")
        expect((await setCutoff("superAdmin", "00000000-0000-4000-8000-000000001899", "2028-05-05")).error?.code).toBe("P0002")
    })

    it("does not miss an SOR ticked while the date is moving", async () => {
        const id = await make("may", 2028)
        for (let i = 0; i < 4; i += 1) {
            const sorId = await sor("2028-01-10")
            for (const c of TICKS.slice(0, 3)) await done(tick(c, sorId, "2028-05-03"))
            await Promise.all([done(setCutoff("superAdmin", id, "2028-05-05")), done(tick("hr_clearance", sorId))])
            expect(await on(id, sorId)).toBe("in_release")
            await done(setCutoff("superAdmin", id, "2028-04-30"))
            expect(await on(id, sorId)).toBe("removed")
        }
    })
})

describe("which release an SOR waits for", () => {
    const waits = async (sorId) => {
        const { release: r, waiting, lateFor, onRelease } = await rowOf(sorId)
        return { release: r && [r.kind, r.year, r.id], waiting, lateFor: lateFor && [lateFor.kind, lateFor.year, lateFor.collectionCutoff], onRelease }
    }

    it("names the release it is on", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-01-10", "2028-04-20")
        expect(await waits(sorId)).toEqual({ release: ["may", 2028, id], waiting: [], lateFor: null, onRelease: true })
        expect(await rowOf(sorId)).toMatchObject({ cycleStart: "2027-10-01", cycleEnd: "2028-03-31" })
        await approve(id)
        expect((await rowOf(sorId)).release).toMatchObject({ id, status: "approved" })
    })

    it("says an SOR of a later cycle waits for it", async () => {
        await make("may", 2028)
        expect(await waits(await readySor("2028-04-01", "2028-04-20"))).toEqual({ release: ["november", 2028, null], waiting: ["cycle"], lateFor: null, onRelease: false })
    })

    it("says so too while the cycle is running and nobody made a Draft", async () => {
        // Far enough ahead that the cycle is never over when this runs.
        expect(await waits(await readySor("2090-05-10", "2090-05-20"))).toMatchObject({ release: ["november", 2090, null], waiting: ["cycle"] })
    })

    it("says an SOR was collected too late for the Draft, by its own cut-off", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-01-10", "2028-05-01")
        expect(await waits(sorId)).toEqual({ release: ["november", 2028, null], waiting: ["collected_late"], lateFor: ["may", 2028, "2028-04-30"], onRelease: false })
        await done(setCutoff("superAdmin", id, "2028-05-01"))
        expect(await waits(sorId)).toMatchObject({ release: ["may", 2028, id], waiting: [], onRelease: true })
    })

    it("names the Draft for one that only misses a tick", async () => {
        const id = await make("may", 2028)
        const sorId = await sor("2028-01-10")
        await done(tick("full_collection", sorId, "2028-04-30"))
        expect(await waits(sorId)).toEqual({ release: ["may", 2028, id], waiting: ["conditions"], lateFor: null, onRelease: false })
    })

    it("passes over a release that is already Approved", async () => {
        await approve(await make("may", 2028))
        const sorId = await sor("2028-01-10")
        await done(tick("full_collection", sorId, "2028-04-20"))
        expect(await waits(sorId)).toEqual({ release: ["november", 2028, null], waiting: ["conditions", "release_closed"], lateFor: ["may", 2028, "2028-04-30"], onRelease: false })
        await approve(await make("november", 2028))
        expect((await waits(sorId)).release).toEqual(["may", 2029, null])
    })

    it("says so when its own release was Approved before its cut-off, collected or not (#1898)", async () => {
        const id = await make("november", 2028)
        await approve(id)
        const late = { release: ["may", 2029, null], lateFor: ["november", 2028, "2028-10-31"], onRelease: false }
        expect(await waits(await readySor("2028-08-20", "2028-10-31"))).toEqual({ ...late, waiting: ["release_closed"] })
        // Collected after the cut-off: that is the reason, not the approval.
        expect(await waits(await readySor("2028-08-20", "2028-11-01"))).toEqual({ ...late, waiting: ["collected_late"] })
        // Not collected yet, so as if it were collected today.
        expect(await waits(await sor("2028-08-20"))).toEqual({ ...late, waiting: ["conditions", "release_closed"] })
        // The next cycle has its own release.
        expect((await waits(await readySor("2028-10-01", "2028-10-31"))).waiting).toEqual(["cycle"])
        // Whoever reads the list of won projects or the SOR's commission reads it too.
        const mine = await readySor("2028-09-01", "2028-10-20")
        const { rows } = await done(call("ordinary", "commission_won_projects", {}))
        expect(rows.find((r) => r.id === mine).schedule).toMatchObject({ waiting: ["release_closed"], lateFor: { kind: "november", year: 2028 } })
    })

    it("tells the Final Approvers while the cut-off has not passed", async () => {
        const id = await make("november", 2028)
        const { rows: [{ d }] } = await sql().query("select ((now() at time zone 'Asia/Manila')::date)::text as d")
        // The table itself takes no cut-off before the cycle's end, so the whole cycle moves to the past.
        const cutoffAt = async (days) => {
            await sql().query("update public.commission_releases set coverage_start = $2::date - 200, coverage_end = $2::date - 30, collection_cutoff = $2::date + $3::integer where id = $1", [id, d, days])
            return (await release(id)).finalApproval.beforeCutoff
        }
        expect(await cutoffAt(1)).toBe(true)
        expect(await cutoffAt(0)).toBe(true)
        expect(await cutoffAt(-1)).toBe(false)
        await cutoffAt(5)
        await approve(id)
        expect((await release(id)).finalApproval.beforeCutoff).toBe(false)
    })

    it("sends a held-back SOR to the release after the Draft", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-01-10", "2028-04-20")
        const line = (await release(id)).lines.find((l) => l.opportunityId === sorId)
        await done(call("superAdmin", "commission_set_line_aside", { p_line_id: line.id, p_how: "held_back", p_reason: "Papers" }))
        expect(await waits(sorId)).toEqual({ release: ["november", 2028, null], waiting: ["held_back"], lateFor: null, onRelease: false })
    })

    it("names none for one paid outside the app", async () => {
        const id = await make("may", 2028)
        const sorId = await readySor("2028-01-10", "2028-04-20")
        const line = (await release(id)).lines.find((l) => l.opportunityId === sorId)
        await done(call("superAdmin", "commission_set_line_aside", { p_line_id: line.id, p_how: "paid_outside", p_reason: "By check" }))
        expect(await rowOf(sorId)).toMatchObject({ release: null, paidOutside: true, onRelease: false, waiting: [] })
    })

    it("sends what was collected in 2026 to the catch-up until that is Approved", async () => {
        const inTime = await readySor("2026-02-10", "2026-12-31")
        const late = await readySor("2026-02-10", "2027-01-01")
        expect((await waits(inTime)).release).toEqual(["catch_up", 2026, null])
        expect(await waits(late)).toMatchObject({ release: ["may", 2027, null], lateFor: ["catch_up", 2026, "2026-12-31"] })
        await approve(await make("catch_up"))
        const missed = await sor("2026-02-10")
        await done(tick("full_collection", missed, "2026-12-31"))
        expect((await waits(missed)).release).toEqual(["may", 2027, null])
    })

    it("names the release each case then really joins", async () => {
        await approve(await make("may", 2028))
        const cases = [["2027-12-10", "2028-05-01"], ["2028-09-30", "2028-10-31"], ["2028-09-30", "2028-11-01"], ["2028-10-01", "2028-10-05"]]
        const sors = []
        for (const c of cases) sors.push(await readySor(...c))
        const said = []
        for (const s of sors) said.push((await waits(s)).release.slice(0, 2).join(" "))
        expect(said).toEqual(["november 2028", "november 2028", "may 2029", "may 2029"])
        const november = await make("november", 2028)
        await approve(november)
        const may = await make("may", 2029)
        expect(await Promise.all(sors.map((s) => on(november, s)))).toEqual(["in_release", "in_release", undefined, undefined])
        expect(await Promise.all(sors.map((s) => on(may, s)))).toEqual([undefined, undefined, "in_release", "in_release"])
    })

    it("answers without a Contract Date, and not at all for an SOR that earns no commission", async () => {
        const id = await sor(null)
        const read = async () => (await sql().query("select public._commission_sor_release(o) as r from public.sales_opportunities o where id = $1", [id])).rows[0].r
        expect(await read()).toMatchObject({ cycleStart: null, release: null, waiting: ["conditions"] })
        await ok(svc().from("sales_opportunities").update({ is_retail: true }).eq("id", id), "retail")
        expect(await read()).toBeNull()
    })

    it("holds no amount, and gives an Operations holder their waiting list without it", async () => {
        const { id: operations } = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "operations")
        const { id: position } = await ok(svc().from("commission_positions").insert({ department_id: operations, name: "Driver", allocation_percent: 100 }).select("id").single(), "driver")
        await ok(svc().from("commission_position_holders").insert({ position_id: position, employee_id: ids.logistics }), "holder")
        const sorId = await sor("2028-01-10")
        expect(JSON.stringify(await rowOf(sorId, "hr"))).not.toMatch(/125000|amount|contractValue/i)
        const own = await rowOf(sorId, "logistics")
        expect(own).toBeTruthy()
        for (const key of ["release", "waiting", "cycleEnd", "lateFor"]) expect(own).not.toHaveProperty(key)
    })
})

describe("the migration", () => {
    it("fills the cut-off of releases made before it, a Released one too, and moves a Draft's lines", async () => {
        const may = await make("may", 2028)
        await approve(may)
        await sql().query("update public.commission_releases set status = 'released', released_at = now(), released_on = '2028-05-20', reference_no = 'R-1' where id = $1", [may])
        const catchUp = await make("catch_up")
        await approve(catchUp)
        const november = await make("november", 2028)
        // As the old rule left it: collected by the end of the cycle, whatever the Contract Date.
        const wrong = await readySor("2028-10-01", "2028-09-15")
        const missing = await readySor("2028-08-01", "2028-10-15")
        const db = await sql().connect()
        const rowsOf = async (text, args) => (await db.query(text, args)).rows
        // Rolled back, so a later migration that changed the same functions is not undone for the next file.
        await db.query("begin")
        try {
            await db.query("insert into public.commission_release_lines (release_id, opportunity_id) values ($1, $2)", [november, wrong])
            await db.query("delete from public.commission_release_lines where opportunity_id = $1", [missing])
            await db.query("alter table public.commission_releases drop column collection_cutoff")
            // The commit-time checks a later migration (#1901) adds would hold the table: run them now.
            await db.query("set constraints all immediate")
            // As it was when this migration ran: an SOR had one line on a release (#1912 gave it one for each part).
            await db.query("drop function public._commission_release_takes_sor(public.commission_releases, uuid, text)")
            await db.query("drop function public._commission_sor_release(public.sales_opportunities, text)")
            await db.query("create unique index on public.commission_release_lines (release_id, opportunity_id)")
            const migration = readFileSync(MIGRATION, "utf8")
            await db.query(migration)
            await db.query(migration)

            const cutoffs = await rowsOf("select id, collection_cutoff::text as cutoff from public.commission_releases")
            expect(Object.fromEntries(cutoffs.map((r) => [r.id, r.cutoff]))).toEqual({ [may]: "2028-04-30", [catchUp]: "2026-12-31", [november]: "2028-10-31" })
            const lines = await rowsOf("select opportunity_id as id, status from public.commission_release_lines where release_id = $1", [november])
            expect(Object.fromEntries(lines.map((l) => [l.id, l.status]))).toEqual({ [wrong]: "removed", [missing]: "in_release" })
            const history = await rowsOf("select action, reason from public.commission_release_events where opportunity_id = $1", [wrong])
            expect(history).toEqual([{ action: "left", reason: expect.stringMatching(/Contract Date/) }])
            expect(await rowsOf("select tgenabled from pg_trigger where tgname = 'commission_releases_locked'")).toEqual([{ tgenabled: "O" }])
        } finally {
            await db.query("rollback")
            db.release()
        }
    })
})
