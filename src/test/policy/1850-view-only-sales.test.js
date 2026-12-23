/**
 * #1850 (spec #1830, ADR 0064): View only on Sales opens the SOR register and
 * registers nothing. Registering needs Full access to Sales, or to Purchasing,
 * or HR or Super Admin: the people whose SOR page offered Register SOR before.
 * Who reads an SOR and who changes it stay the SOR's own rules.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ensureCastLoaded, clientFor, ids } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { canRead, tryInsert, tryUpdate, RLS_VIOLATION } from "./support/access.js"
import { makeSor, sorPayload, liveSaleTypeFields, dropLiveSaleType, MARKER } from "./support/rows.js"

const groups = {}
const made = []
let saleType

/** A group of its own, as a Super Admin makes on screen (#1837). */
async function makeGroup(name, rights) {
    const { rows } = await sql().query(`insert into public.access_groups (name) values ($1) returning id`, [`1850 test: ${name}`])
    for (const [right, level] of Object.entries(rights)) {
        await sql().query(`insert into public.access_group_rights (group_id, right_key, level) values ($1, $2, $3)`, [rows[0].id, right, level])
    }
    return rows[0].id
}

const starting = async (key) => (await sql().query(`select id from public.access_groups where key = $1`, [key])).rows[0].id

const groupsOf = async (employeeId) =>
    (await sql().query(`select group_id from public.access_group_members where employee_id = $1`, [employeeId])).rows.map((r) => r.group_id)

/** Leaves the person in exactly these groups. */
async function setGroups(employeeId, groupIds) {
    await sql().query(`delete from public.access_group_members where employee_id = $1 and group_id <> all($2::uuid[])`, [employeeId, groupIds])
    await sql().query(
        `insert into public.access_group_members (group_id, employee_id) select g, $1 from unnest($2::uuid[]) g on conflict do nothing`,
        [employeeId, groupIds],
    )
}

/** Runs `what` with the person in these groups only, then puts theirs back. */
async function holding(key, groupIds, what) {
    const before = await groupsOf(ids[key])
    await setGroups(ids[key], groupIds)
    try {
        return await what(await clientFor(key))
    } finally {
        await setGroups(ids[key], before)
    }
}

async function register(client, key) {
    const result = await tryInsert(client, "sales_opportunities", sorPayload(ids[key], undefined, saleType))
    if (result.id) made.push(result.id)
    return result
}

beforeAll(async () => {
    await ensureCastLoaded()
    saleType = await liveSaleTypeFields()
    groups.salesView = await makeGroup("Sales view", { sales: "view" })
    groups.purchasingView = await makeGroup("Purchasing view", { purchasing: "view" })
    for (const key of ["sales", "purchasing", "hr", "super_admin", "retail", "finance"]) groups[key] = await starting(key)
})

afterAll(async () => {
    for (const id of made) await serviceClient().from("sales_opportunities").delete().eq("id", id)
    await sql().query(`delete from public.access_groups where name like '1850 test: %'`)
    await dropLiveSaleType()
})

describe("registering an SOR", () => {
    const refused = [
        ["View only on Sales", ["salesView"]],
        ["no right at all", []],
        ["View only on Sales and on Purchasing", ["salesView", "purchasingView"]],
        ["Retail and Finance", ["retail", "finance"]],
    ]
    it.each(refused)("is refused with %s", async (_, names) => {
        await holding("outsider", names.map((n) => groups[n]), async (client) => {
            const result = await register(client, "outsider")
            expect(result.ok).toBe(false)
            expect(result.code).toBe(RLS_VIOLATION)
        })
    })

    const allowed = [
        ["Full Sales", ["sales"]],
        ["Full Purchasing", ["purchasing"]],
        ["HR", ["hr"]],
        ["Super Admin", ["super_admin"]],
        ["View only on Sales and Full Purchasing", ["salesView", "purchasing"]],
        ["View only on Sales and Full Sales", ["salesView", "sales"]],
    ]
    it.each(allowed)("is allowed with %s", async (_, names) => {
        await holding("outsider", names.map((n) => groups[n]), async (client) => {
            expect(await register(client, "outsider")).toMatchObject({ ok: true })
        })
    })

    it("still needs the caller's own name", async () => {
        const result = await register(await clientFor("dealOwner"), "support")
        expect(result.code).toBe(RLS_VIOLATION)
    })

    it("follows a move between View only and Full access at once", async () => {
        await holding("outsider", [groups.salesView], async (client) => {
            expect((await register(client, "outsider")).ok).toBe(false)
            await setGroups(ids.outsider, [groups.sales])
            expect((await register(client, "outsider")).ok).toBe(true)
            await setGroups(ids.outsider, [groups.salesView])
            expect((await register(client, "outsider")).ok).toBe(false)
        })
    })

    it("is what my_access reports as view", async () => {
        await holding("outsider", [groups.salesView], async (client) => {
            const { data } = await client.rpc("my_access")
            expect(data).toEqual({ sales: "view" })
        })
    })
})

describe("a person with View only on a Deal Team", () => {
    let sorId
    let otherId

    beforeAll(async () => {
        sorId = await makeSor({ registeredBy: ids.support, dealOwnerId: ids.dealOwner })
        otherId = await makeSor({ registeredBy: ids.support, dealOwnerId: ids.support })
        made.push(sorId, otherId)
    })

    it("still reads and changes their SOR", async () => {
        await holding("dealOwner", [groups.salesView], async (client) => {
            expect(await canRead(client, "sales_opportunities", sorId)).toBe(true)
            expect(await tryUpdate(client, "sales_opportunities", sorId, { project_title: `${MARKER} Retitled` }))
                .toMatchObject({ ok: true, affected: 1 })
            const item = await tryInsert(client, "sales_opportunity_items", {
                opportunity_id: sorId, product_name: `${MARKER} Line`, quantity: 1, unit_price: 100,
            })
            expect(item).toMatchObject({ ok: true })
            const note = await tryInsert(client, "sales_opportunity_logs", {
                opportunity_id: sorId, author_id: ids.dealOwner, type: "COMMENT", content: `${MARKER} Note`,
            })
            expect(note).toMatchObject({ ok: true })
        })
    })

    it("sees no more SORs than before", async () => {
        await holding("dealOwner", [groups.salesView], async (client) => {
            expect(await canRead(client, "sales_opportunities", otherId)).toBe(false)
        })
    })
})
