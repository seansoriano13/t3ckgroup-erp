/**
 * Sign-in is limited to the employee list.
 *
 *   an email that is not on the list cannot create a login
 *   an active employee's email can
 *   a removed employee's email cannot
 */
import { describe, it, expect, afterAll } from "vitest"
import { randomUUID } from "node:crypto"
import { anonymousClient } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const svc = () => serviceClient()
const madeUsers = []
const madeEmployees = []

const fresh = (prefix) => `${prefix}-${randomUUID().slice(0, 8)}@policy.fixture`
// Auth refuses a password over 72 characters.
const password = () => `Pw-${randomUUID()}`

async function addEmployee(email, isDeleted) {
    const { data, error } = await svc()
        .from("employees")
        .insert({ email, name: "[policy-tier] Signup Check", department: "Sales", role: "Employee", is_deleted: isDeleted })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding employee: ${error.message}`)
    madeEmployees.push(data.id)
}

async function loginCount(email) {
    const { rows } = await sql().query("select count(*)::int as n from auth.users where lower(email) = $1", [email])
    return rows[0].n
}

afterAll(async () => {
    for (const id of madeUsers) await svc().auth.admin.deleteUser(id)
    if (madeEmployees.length) await svc().from("employees").delete().in("id", madeEmployees)
})

describe("Only people on the employee list can get a login", () => {
    it("refuses an email that is not on the list", async () => {
        const email = fresh("not-staff")
        const { data, error } = await anonymousClient().auth.signUp({ email, password: password() })
        if (data?.user?.id) madeUsers.push(data.user.id)
        expect(error?.message).toMatch(/employee list/)
        expect(await loginCount(email)).toBe(0)
    })

    it("accepts the email of an active employee", async () => {
        const email = fresh("new-hire")
        await addEmployee(email, false)
        const { data, error } = await anonymousClient().auth.signUp({ email, password: password() })
        if (data?.user?.id) madeUsers.push(data.user.id)
        expect(error).toBeNull()
        expect(await loginCount(email)).toBe(1)
    })

    it("refuses the email of a removed employee", async () => {
        const email = fresh("left-company")
        await addEmployee(email, true)
        const { data, error } = await anonymousClient().auth.signUp({ email, password: password() })
        if (data?.user?.id) madeUsers.push(data.user.id)
        expect(error?.message).toMatch(/employee list/)
        expect(await loginCount(email)).toBe(0)
    })
})
