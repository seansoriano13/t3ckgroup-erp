/**
 * #1842 (spec #1830): the rules and functions of Purchase Requests, Canvasses,
 * IPAS, payments, Transmittals and OPEX ask the access engine, and who reads
 * supplier bank details does not change.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { FIXTURE_FUNCTIONS } from "./support/switchFixtures.js"
import { switchReaders } from "./support/switchReaders.js"
import { trySetAccess } from "./support/access.js"

const svc = () => serviceClient()

beforeAll(async () => {
    await ensureCastLoaded()
})

// The function names and policy tables that belong to these modules.
const MODULE = /purchas|canvass|ipas|transmittal|packing|opex|currency|finance|logistics/i

describe("no rule or function of these modules reads an old switch", () => {
    it("finds readers in the catalogue at all, and leaves the allowed ones out", async () => {
        const all = await switchReaders()
        const [known] = FIXTURE_FUNCTIONS
        expect(all.map((r) => r.name)).toContain(known)
        const rest = await switchReaders({ allow: [known] })
        expect(rest.map((r) => r.name)).not.toContain(known)
        expect(rest).toHaveLength(all.length - 1)
    })

    it("names none of them", async () => {
        const readers = (await switchReaders())
            .filter((r) => MODULE.test(r.table ?? r.name))
            .map((r) => `${r.kind} ${r.name}: ${r.columns.join(", ")}`)
        expect(readers).toEqual([])
    })
})

describe("the service role can ask the engine (the OPEX Report edge function)", () => {
    const has = (employee, right) => svc().rpc("_employee_has_access", { p_employee: employee, p_right: right })

    it("answers yes for Finance access and a Super Admin, and no for anyone else", async () => {
        expect((await has(ids.finance, "finance")).data).toBe(true)
        expect((await has(ids.superAdmin, "super_admin")).data).toBe(true)
        expect((await has(ids.ordinary, "finance")).data).toBe(false)
        expect((await has(ids.ordinary, "super_admin")).data).toBe(false)
    })

    it("is not open to a signed-in person", async () => {
        const client = await clientFor("ordinary")
        const { error } = await client.rpc("_employee_has_access", { p_employee: ids.finance, p_right: "finance" })
        expect(error?.code).toBe("42501")
    })
})

describe("who reads supplier bank details is unchanged", () => {
    const reads = async (who) => {
        const { data, error } = await (await clientFor(who)).rpc("ipas_can_read_bank_details")
        if (error) throw new Error(error.message)
        return data
    }
    const CAN = ["finance", "superAdmin"]
    const CANNOT = ["ordinary", "dealOwner", "head", "hr", "leaveManager", "flowEditor", "ipasSigner"]
    let viewGroup

    beforeAll(async () => {
        const { rows } = await sql().query(
            "insert into public.access_groups (name) values ('1842 view only') returning id",
        )
        viewGroup = rows[0].id
        await sql().query(
            `insert into public.access_group_rights (group_id, right_key, level)
             values ($1, 'purchasing', 'view'), ($1, 'finance', 'view')`,
            [viewGroup],
        )
    })

    afterAll(async () => {
        await sql().query("delete from public.access_groups where id = $1", [viewGroup])
        await sql().query("delete from public.ipas_signer_lists where employee_id = $1", [ids.ipasSigner])
    })

    it("is Finance access and Super Admins, and not people without a right", async () => {
        for (const who of CAN) expect(await reads(who), who).toBe(true)
        for (const who of CANNOT) expect(await reads(who), who).toBe(false)
    })

    it("follows Purchasing access, and never Logistics or View only", async () => {
        const admin = await clientFor("superAdmin")
        const set = async (right, on) => expect((await trySetAccess(admin, ids.ordinary, right, on)).ok).toBe(true)
        try {
            await set("purchasing", true)
            expect(await reads("ordinary")).toBe(true)
            await set("purchasing", false)
            await set("logistics", true)
            expect(await reads("ordinary")).toBe(false)
            await set("logistics", false)
            await sql().query("insert into public.access_group_members (group_id, employee_id) values ($1, $2)", [
                viewGroup,
                ids.ordinary,
            ])
            expect(await reads("ordinary")).toBe(false)
        } finally {
            await sql().query("delete from public.access_group_members where group_id = $1", [viewGroup])
            await set("purchasing", false)
            await set("logistics", false)
        }
    })

    it("includes whoever signs section 1 or 3, and no other list", async () => {
        const onList = (list) =>
            sql().query("insert into public.ipas_signer_lists (list_key, employee_id) values ($1, $2)", [
                list,
                ids.ipasSigner,
            ])
        const off = () => sql().query("delete from public.ipas_signer_lists where employee_id = $1", [ids.ipasSigner])
        for (const list of ["s1_approved", "s3_approved"]) {
            await off()
            await onList(list)
            expect(await reads("ipasSigner"), list).toBe(true)
        }
        await off()
        await onList("s6_approved")
        expect(await reads("ipasSigner")).toBe(false)
    })
})
