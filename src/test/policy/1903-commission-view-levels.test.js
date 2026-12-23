/**
 * Who sees what of commission (#1903, ADR 0065): everyone their own amounts and their department's
 * total, a head also each person in it, the full view everything.
 * 20270130140000_1903_commission_view_levels.sql
 *
 * SOR `mine` (CP, 125,000, pool 1,026.79): dealOwner owns it, support supports, head is its Sales
 * Director. SOR `other` is the same with closingSales as Sales Director and head as the support.
 * Operations gets 25% (256.70): Site Lead 35% (the manager position, logistics), Packer 45% (subHead
 * 75, technical 25), the fund 20%. Administration gets 15% (154.02): Office Lead 60% (the manager
 * position, outsider), Clerk 40% (ordinary). subHead has the employee's Head switch on.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { addDays, format } from "date-fns"
import { manilaToday, parseManilaDate } from "@/lib/manilaDate"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, ok, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const WON = "2026-02-10"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const OPERATIONS = 256.7
const ADMINISTRATION = 154.02
const SALES = 513.39
const PAID = { dealOwner: 308.04, support: 128.35, director: 77.01, logistics: 89.84, subHead: 86.64, technical: 28.88, outsider: 92.41, ordinary: 61.61 }
/** Keys no one without the full view ever gets. */
const HIDDEN = [
    "contractValue", "commissionableRevenue", "commissionPool", "salesShareAmount", "unattributedSalesAmount",
    "totalContractValue", "totalCommissionableRevenue", "totalCommissionPool", "salesDeptTotal", "otherDeptsTotal",
]

let restore
const departments = {}
const positions = {}
let mine
let other
const extra = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const breakdown = (key, id = mine) => done(call(key, "commission_sor_breakdown", { p_opportunity_id: id }))
const dashboard = (key) => done(call(key, "commission_dashboard", { p_scope: "REALIZED" }))
const person = (key) => done(call(key, "commission_person"))
const setManager = (key, department, position) =>
    call(key, "commission_set_manager_position", { p_department_id: departments[department], p_position_id: position && positions[position] })
const setHolders = (position, holders, opportunityId = null) =>
    done(call("superAdmin", "commission_set_position_holders", { p_position_id: positions[position], p_holders: holders, p_opportunity_id: opportunityId }))
const holder = (key, startsOn = null, endsOn = null, percent = null) => ({ employeeId: ids[key], percent, startsOn, endsOn })
const daysFromToday = (n) => format(addDays(parseManilaDate(manilaToday()), n), "yyyy-MM-dd")
const round = (n) => Math.round(n * 100) / 100
const nameOf = (id) => Object.keys(ids).find((key) => ids[key] === id)

/** Every object in a payload, at every depth. */
const objectsIn = (value) => (value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objectsIn)] : [])
/** Every peso figure in a payload, whatever key it sits under. */
const pesosIn = (payload) =>
    [...new Set(objectsIn(payload).flatMap((o) => Object.entries(o)
        .filter(([key, v]) => typeof v === "number" && v !== 0 && !/percent|count|year/i.test(key))
        .map(([, v]) => round(v))))].sort((a, b) => a - b)
const sorted = (...values) => [...new Set(values)].sort((a, b) => a - b)
const expectNothingHidden = (payload) => {
    for (const object of objectsIn(payload)) for (const key of HIDDEN) expect(object).not.toHaveProperty(key)
}
const departmentOf = (payload, name) => payload.departmentShares.find((d) => d.name === name)
/** Whose amounts a payload has: the people beside an amount. */
const peopleWithAmounts = (payload) =>
    [...new Set(objectsIn(payload).filter((o) => o.employee && "amount" in o).map((o) => nameOf(o.employee.id)))].sort()
const listed = (data) => Object.fromEntries(data.salesEmployees.map((e) => [nameOf(e.employeeId), round(e.totalCommissionShare)]))

async function sor(contractDate, values = {}, registeredBy = ids.dealOwner) {
    const id = await makeSor({ registeredBy, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, salesDirectorId: ids.head })
    await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date: contractDate, ...values }).eq("id", id), "sor")
    return id
}
const usualHolders = async () => {
    await setHolders("Site Lead", [holder("logistics")])
    await setHolders("Packer", [holder("subHead", null, null, 75), holder("technical", null, null, 25)])
    await setHolders("Office Lead", [holder("outsider")])
    await setHolders("Clerk", [holder("ordinary")])
}
const levels = async (key, id = mine) =>
    (await sql().query(
        `select d.key, l.is_head from sales_opportunities o, public._commission_sor_levels(o, $2) l
           join commission_departments d on d.id = l.department_id where o.id = $1 order by 1`, [id, ids[key]],
    )).rows.map((r) => [r.key, r.is_head])

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await svc().from("commission_position_holders").delete().not("id", "is", null)
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, department, percent] of [
        ["Site Lead", "operations", 35], ["Packer", "operations", 45], ["Department Reserve Fund", "operations", 20],
        ["Office Lead", "administration", 60], ["Clerk", "administration", 40], ["Sales Admin", "sales", 100],
    ]) {
        const row = await ok(
            svc().from("commission_positions").insert({ department_id: departments[department], name, allocation_percent: percent }).select("id").single(), name,
        )
        positions[name] = row.id
    }
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
    mine = await sor(WON)
    other = await sor(WON, { support_sales_1_id: ids.head, sales_director_id: ids.closingSales })
})
beforeEach(async () => {
    await sql().query("delete from public.commission_position_holders")
    await usualHolders()
    await done(setManager("superAdmin", "operations", "Site Lead"))
    await done(setManager("superAdmin", "administration", "Office Lead"))
    await sql().query("delete from public.commission_change_log")
    if (extra.length) await svc().from("sales_opportunities").delete().in("id", extra.splice(0))
})
afterAll(async () => {
    await svc().from("sales_opportunities").delete().in("id", [mine, other, ...extra])
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await sql().query("delete from public.commission_position_holders")
    await restore()
    await sql().query("delete from public.commission_change_log")
})

describe("everyone", () => {
    it("sees their own amount and their department's total on an SOR, and no other figure", async () => {
        // subHead has the Head switch on: it gives nothing.
        for (const [key, total] of [["technical", OPERATIONS], ["subHead", OPERATIONS], ["ordinary", ADMINISTRATION], ["dealOwner", SALES], ["support", SALES]]) {
            const data = await breakdown(key)
            expect(pesosIn(data), key).toEqual(sorted(PAID[key], total))
            expectNothingHidden(data)
            expect(peopleWithAmounts(data), key).toEqual([key])
            expect(data, key).not.toHaveProperty("teamShares")
            expect(data.departmentShares.filter((d) => "amount" in d), key).toHaveLength(1)
            expect(data.departmentShares.some((d) => "isHead" in d), key).toBe(false)
            // The percentages stay open to all.
            expect(data.departmentShares.map((d) => d.allocationPercent).sort((a, b) => a - b)).toEqual([5, 5, 15, 25, 50])
        }
    })

    it("sees the same on the Pool tab, added up over the SORs they have a share on", async () => {
        const data = await dashboard("technical")
        expect(data.fullView).toBe(false)
        expectNothingHidden(data)
        expect(listed(data)).toEqual({ technical: round(28.878348 * 2) })
        expect(data.departmentTotals.filter((d) => "amount" in d).map((d) => [d.name, round(d.amount)])).toEqual([["Operations", round(256.696428 * 2)]])
        expect(data.departmentTotals.some((d) => "isHead" in d)).toBe(false)
        expect(pesosIn(data)).toEqual(sorted(PAID.technical, OPERATIONS, round(28.878348 * 2), round(256.696428 * 2)))
    })

    it("sees the same on My commission", async () => {
        const data = await person("technical")
        const row = data.realized.find((s) => s.id === mine)
        expect(row).toMatchObject({ amount: PAID.technical, departments: [{ name: "Operations", amount: OPERATIONS }] })
        expect(row.departments[0]).not.toHaveProperty("isHead")
        expect(pesosIn(data)).toEqual(sorted(PAID.technical, OPERATIONS))
        expectNothingHidden(data)
    })

    it("gets a total for each department they have a share in on that SOR, and only on that one", async () => {
        const id = await sor(WON, { support_sales_1_id: ids.technical })
        extra.push(id)
        expect(pesosIn(await breakdown("technical", id))).toEqual(sorted(PAID.technical, PAID.support, OPERATIONS, SALES))
        expect(pesosIn(await breakdown("technical", mine))).toEqual(sorted(PAID.technical, OPERATIONS))
    })

    it("gets no amount with no share: HR, someone who can only open the SOR, and a deleted employee", async () => {
        for (const key of ["hr", "warehouse", "deleted"]) {
            expect(pesosIn(await dashboard(key)), key).toEqual([])
            expect(await levels(key), key).toEqual([])
        }
        // Every employee may see a won SOR's percentages (#1905); a deleted one may not.
        expect(pesosIn(await breakdown("hr", mine))).toEqual([])
        expect((await call("deleted", "commission_sor_breakdown", { p_opportunity_id: mine })).error?.code).toBe("42501")
        // Whoever registered an SOR can open it without a share: percentages only.
        const id = await sor(WON, {}, ids.stageParticipant)
        extra.push(id)
        expect(pesosIn(await breakdown("stageParticipant", id))).toEqual([])
        await ok(svc().from("sales_opportunities").update({ support_sales_1_id: ids.deleted, sales_director_id: ids.deleted }).eq("id", id), "deleted on it")
        expect(await levels("deleted", id)).toEqual([])
    })
})

describe("a head", () => {
    it("sees each person of their own department on an SOR, and nobody from another", async () => {
        const data = await breakdown("logistics")
        expect(peopleWithAmounts(data)).toEqual(["logistics", "subHead", "technical"])
        expect(departmentOf(data, "Operations")).toMatchObject({ isHead: true })
        const packer = departmentOf(data, "Operations").positions.find((p) => p.name === "Packer")
        expect(packer.holders.map((h) => [nameOf(h.employee.id), round(h.amount)]).sort()).toEqual([["subHead", PAID.subHead], ["technical", PAID.technical]])
        for (const name of ["Administration", "Sales", "Human Resources"]) expect(departmentOf(data, name)).not.toHaveProperty("amount")
        for (const p of departmentOf(data, "Administration").positions) {
            expect(p).not.toHaveProperty("amount")
            for (const h of p.holders) expect(h).not.toHaveProperty("amount")
        }
        for (const s of data.salesRoleShares) expect(s).not.toHaveProperty("amount")
        expect(data.teamShares.map((s) => nameOf(s.employee.id)).sort()).toEqual(["subHead", "technical"])
        // Their own share stays apart.
        expect(data.positionShares.map((s) => nameOf(s.employee.id))).toEqual(["logistics"])
        expectNothingHidden(data)

        expect(peopleWithAmounts(await breakdown("outsider"))).toEqual(["ordinary", "outsider"])
    })

    it("sees their people with their totals on the Pool tab", async () => {
        const data = await dashboard("logistics")
        expect(listed(data)).toEqual({ logistics: round(89.84375 * 2), subHead: round(86.635045 * 2), technical: round(28.878348 * 2) })
        expect(data.departmentTotals.filter((d) => "amount" in d)).toMatchObject([{ name: "Operations", isHead: true }])
        for (const e of data.salesEmployees) expect(e).not.toHaveProperty("totalContractValue")
        expectNothingHidden(data)
        expect((await person("logistics")).realized.find((s) => s.id === mine).departments).toEqual([{ name: "Operations", amount: OPERATIONS, isHead: true }])
        // Their page still has only their own amount.
        expect(pesosIn(await person("logistics"))).toEqual(sorted(PAID.logistics, OPERATIONS))
    })

    it("does not see what one of their people gets from another department", async () => {
        // technical also supports on Sales here: 28.88 as Packer is theirs to see, 128.35 is not.
        const id = await sor(WON, { support_sales_1_id: ids.technical })
        extra.push(id)
        const data = await breakdown("logistics", id)
        expect(pesosIn(data)).not.toContain(PAID.support)
        expect(listed(await dashboard("logistics")).technical).toBe(round(28.878348 * 3))
    })

    it("of Sales sees people only on SORs where they are the Sales Director", async () => {
        const data = await breakdown("head", mine)
        expect(data.salesRoleShares.map((s) => [nameOf(s.employee.id), round(s.amount)])).toEqual([
            ["dealOwner", PAID.dealOwner], ["support", PAID.support], ["head", PAID.director],
        ])
        expect(departmentOf(data, "Sales")).toMatchObject({ isHead: true })
        expect(peopleWithAmounts(data)).toEqual(["dealOwner", "head", "support"])
        expectNothingHidden(data)

        const elsewhere = await breakdown("head", other)
        expect(peopleWithAmounts(elsewhere)).toEqual(["head"])
        expect(pesosIn(elsewhere)).toEqual(sorted(PAID.support, SALES))
        // Added up over `mine` alone for the others, and over both for themselves.
        expect(listed(await dashboard("head"))).toEqual({ dealOwner: PAID.dealOwner, support: PAID.support, head: round(77.008928 + 128.348214) })
        // The day someone else is named, the view is gone.
        const id = await sor(WON)
        extra.push(id)
        expect(await levels("head", id)).toEqual([["sales", true]])
        await ok(svc().from("sales_opportunities").update({ sales_director_id: ids.closingSales }).eq("id", id), "new director")
        expect(await levels("head", id)).toEqual([])
    })

    it("is not made by the employee's Head switch", async () => {
        const { is_head } = await ok(svc().from("employees").select("is_head").eq("id", ids.subHead).single(), "switch")
        expect(is_head).toBe(true)
        expect(await levels("subHead")).toEqual([["operations", false]])
        // And logistics, a head here, has the switch off.
        expect((await ok(svc().from("employees").select("is_head").eq("id", ids.logistics).single(), "switch")).is_head).toBe(false)
    })
})

describe("losing or gaining the manager position", () => {
    it("takes the view away the day after the last day, on old SORs too", async () => {
        await setHolders("Site Lead", [holder("logistics", null, manilaToday())])
        expect(peopleWithAmounts(await breakdown("logistics"))).toEqual(["logistics", "subHead", "technical"])

        await setHolders("Site Lead", [holder("logistics", null, daysFromToday(-1)), holder("warehouse", manilaToday())])
        // They keep their own share and the total of a sale won in their days.
        expect(pesosIn(await breakdown("logistics"))).toEqual(sorted(PAID.logistics, OPERATIONS))
        expect(Object.keys(listed(await dashboard("logistics")))).toEqual(["logistics"])
        // The one who took over did not hold it on the Contract Date.
        expect(await levels("warehouse")).toEqual([])
    })

    it("starts with the SORs won on or after the start day", async () => {
        const before = await sor("2026-02-14")
        const after = await sor("2026-02-15")
        extra.push(before, after)
        await setHolders("Site Lead", [holder("logistics", "2026-02-15")])
        expect(await levels("logistics", before)).toEqual([])
        expect(await levels("logistics", after)).toEqual([["operations", true]])
    })

    it("follows the flag at once when another position becomes the manager position", async () => {
        await done(setManager("superAdmin", "operations", "Packer"))
        expect(await levels("logistics")).toEqual([["operations", false]])
        expect(await levels("technical")).toEqual([["operations", true]])
        await done(setManager("superAdmin", "operations", null))
        expect(await levels("technical")).toEqual([["operations", false]])
    })

    it("works for one SOR when that SOR names its own holder, and only there", async () => {
        await setHolders("Site Lead", [{ employeeId: ids.warehouse, percent: null }], mine)
        expect(await levels("warehouse", mine)).toEqual([["operations", true]])
        expect(await levels("warehouse", other)).toEqual([])
        expect(await levels("logistics", mine)).toEqual([])
        expect(await levels("logistics", other)).toEqual([["operations", true]])
        await setHolders("Site Lead", [], mine)
        expect(await levels("warehouse", mine)).toEqual([])
    })
})

describe("the manager position", () => {
    const flagged = async () => (await ok(svc().from("commission_positions").select("name").eq("is_manager", true).order("name"), "flag")).map((p) => p.name)

    it("is chosen by a Super Admin only, one per department, with a history line", async () => {
        for (const key of ["checkByTwo", "finance", "hr", "head", "logistics"]) {
            expect((await setManager(key, "operations", "Packer")).error?.code, key).toBe("42501")
        }
        await done(setManager("superAdmin", "operations", "Packer"))
        await done(setManager("superAdmin", "operations", "Packer"))
        expect(await flagged()).toEqual(["Office Lead", "Packer"])
        await done(setManager("superAdmin", "operations", null))
        const log = await ok((await clientFor("superAdmin")).from("commission_change_log").select("subject, label, old_value, new_value, actor_id").order("created_at"), "log")
        const line = { subject: "manager_position", label: "Operations: manager position", actor_id: ids.superAdmin }
        expect(log).toEqual([
            { ...line, old_value: [{ name: "Site Lead" }], new_value: [{ name: "Packer" }] },
            { ...line, old_value: [{ name: "Packer" }], new_value: [] },
        ])
        await expect(sql().query("update public.commission_positions set is_manager = true where department_id = $1 and name <> 'Department Reserve Fund'", [departments.operations]))
            .rejects.toThrow(/one_manager_per_department/)
    })

    it("is never the Reserve Fund, in Sales, or another department's", async () => {
        expect((await setManager("superAdmin", "operations", "Department Reserve Fund")).error?.code).toBe("22023")
        expect((await setManager("superAdmin", "sales", "Sales Admin")).error?.code).toBe("22023")
        expect((await setManager("superAdmin", "operations", "Clerk")).error?.code).toBe("P0002")
        const admin = await clientFor("superAdmin")
        expect((await admin.from("commission_positions").update({ name: "department reserve fund" }).eq("id", positions["Site Lead"])).error?.code).toBe("22023")
        expect(await flagged()).toEqual(["Office Lead", "Site Lead"])
    })

    it("cannot be changed past the history, while the rest of a position still can", async () => {
        const admin = await clientFor("superAdmin")
        expect((await admin.from("commission_positions").update({ is_manager: false }).eq("id", positions["Site Lead"])).error?.code).toBe("42501")
        expect((await admin.from("commission_positions").insert({ department_id: departments.human_resources, name: "X", allocation_percent: 1, is_manager: true })).error?.code).toBe("42501")
        expect((await admin.from("commission_positions").update({ name: "Packer", allocation_percent: 45 }).eq("id", positions.Packer)).error).toBeNull()
        const added = await ok(admin.from("commission_positions").insert({ department_id: departments.human_resources, name: "Recruiter", allocation_percent: 100 }).select("id").single(), "added")
        await done(admin.rpc("commission_set_manager_position", { p_department_id: departments.human_resources, p_position_id: added.id }))
        await sql().query("delete from public.commission_change_log")
        await ok(admin.from("commission_positions").delete().eq("id", added.id), "removed")
        const log = await ok(svc().from("commission_change_log").select("subject, old_value, new_value, actor_id"), "log")
        expect(log).toEqual([{ subject: "manager_position", old_value: [{ name: "Recruiter" }], new_value: [], actor_id: ids.superAdmin }])
    })
})

describe("heads outside one SOR", () => {
    const headed = async (key) =>
        (await sql().query("select d.key from public._commission_headed_departments($1) h join commission_departments d on d.id = h.department_id order by 1", [ids[key]])).rows.map((r) => r.key)
    const headsOf = async (key) =>
        (await sql().query("select employee_id from public._commission_heads_of($1)", [ids[key]])).rows.map((r) => nameOf(r.employee_id)).sort()

    it("are today's holders of the manager position, and the Sales Directors named on SORs", async () => {
        expect(await headed("logistics")).toEqual(["operations"])
        expect(await headed("head")).toEqual(["sales"])
        for (const key of ["subHead", "technical", "dealOwner", "deleted"]) expect(await headed(key), key).toEqual([])
        expect(await headsOf("technical")).toEqual(["logistics"])
        expect(await headsOf("logistics")).toEqual([])
        expect(await headsOf("support")).toEqual(["head"])
        expect(await headsOf("dealOwner")).toEqual(["closingSales", "head"])

        // Named on one SOR as its manager position: no head outside that SOR.
        await setHolders("Site Lead", [{ employeeId: ids.warehouse, percent: null }], mine)
        expect(await headed("warehouse")).toEqual([])
    })

    it("change on the start and end days", async () => {
        await setHolders("Site Lead", [holder("logistics", null, manilaToday()), holder("warehouse", daysFromToday(1))])
        expect([await headed("logistics"), await headed("warehouse"), await headsOf("technical")]).toEqual([["operations"], [], ["logistics"]])
        await setHolders("Site Lead", [holder("logistics", null, daysFromToday(-1)), holder("warehouse", manilaToday())])
        expect([await headed("logistics"), await headed("warehouse"), await headsOf("technical")]).toEqual([[], ["operations"], ["warehouse"]])
    })
})

describe("a Released release", () => {
    let releaseId
    const card = (key, employee) =>
        call(key, "commission_release_card", { p_release_id: releaseId, ...(employee ? { p_employee_id: ids[employee] } : {}) })
    const clear = async () => {
        await sql().query("delete from public.commission_releases")
        await sql().query("delete from public.commission_release_conditions")
        await svc().from("notifications").delete().like("type", "COMMISSION%")
    }

    beforeEach(async () => {
        await clear()
        releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        for (const id of [mine, other]) {
            for (const condition of TICKS) {
                await done(call("superAdmin", "commission_tick_condition", {
                    p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-03-05" : null,
                }))
            }
        }
        const lines = await ok(svc().from("commission_release_lines").select("id, opportunity_id").eq("release_id", releaseId), "lines")
        // technical loses half on `mine`.
        await done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lines.find((l) => l.opportunity_id === mine).id, p_employee_id: ids.technical, p_percent: 50, p_reason: "Late" }))
        for (const { id } of lines) {
            await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: id, p_step: "approve", p_answer: "approved" }))
        }
        await approveWholeRelease(releaseId)
        await done(call("finance", "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK-1", p_released_on: "2026-05-15" }))
    })
    afterAll(async () => {
        await clear()
        await purgeEngine("commission_line")
        await clearFinalApproval()
    })

    it("gives a person their department's total, which tells nothing of a co-worker's cut", async () => {
        const data = await done(card("subHead"))
        expect(data.departments).toEqual([{ name: "Operations", amount: round(256.696428 * 2) }])
        expect(pesosIn(data)).toEqual(sorted(PAID.subHead, PAID.subHead * 2, round(256.696428 * 2)))
        expect((await call("subHead", "commission_release", { p_release_id: releaseId })).error?.code).toBe("42501")
        expect((await card("subHead", "technical")).error?.code).toBe("42501")
    })

    it("gives a head each of their people, by what the release pays them", async () => {
        const [operations, ...rest] = (await done(card("logistics"))).departments
        expect(rest).toEqual([])
        expect(operations).toMatchObject({ name: "Operations", isHead: true, amount: round(256.696428 * 2) })
        expect(Object.fromEntries(operations.people.map((p) => [nameOf(p.employee.id), p.amount]))).toEqual({
            logistics: PAID.logistics * 2, subHead: PAID.subHead * 2, technical: round(14.44 + 28.88),
        })
        expect((await call("logistics", "commission_release", { p_release_id: releaseId })).error?.code).toBe("42501")
        expect((await card("logistics", "technical")).error?.code).toBe("42501")

        // Sales: only the people of `mine`, while the total covers both SORs they have a share on.
        const [sales] = (await done(card("head"))).departments
        expect(sales.amount).toBe(round(513.392857 * 2))
        expect(sales.people.map((p) => [nameOf(p.employee.id), p.amount]).sort()).toEqual([["dealOwner", PAID.dealOwner], ["head", PAID.director], ["support", PAID.support]])
    })

    it("takes the people away with the manager position, and keeps the person's own card", async () => {
        await setHolders("Site Lead", [holder("logistics", null, daysFromToday(-1))])
        const data = await done(card("logistics"))
        expect(data.departments).toEqual([{ name: "Operations", amount: round(256.696428 * 2) }])
        expect(data.total).toBe(PAID.logistics * 2)
    })

    it("still opens for a head it pays nothing, and for no one else", async () => {
        // Named as the manager position of `mine` after the release: a head there, with no amount on it.
        await setHolders("Site Lead", [{ employeeId: ids.warehouse, percent: null }], mine)
        const data = await done(card("warehouse"))
        expect(data).toMatchObject({ lines: [], total: 0, state: null, canConfirm: false, departments: [{ name: "Operations", isHead: true, amount: OPERATIONS }] })
        expect((await person("warehouse")).releases.map((r) => r.id)).toEqual([releaseId])
        expect((await card("hr")).error?.code).toBe("P0002")
        expect((await person("hr")).releases).toEqual([])
    })
})
