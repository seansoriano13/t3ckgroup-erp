/**
 * E2: a browser's push subscription belongs to whoever turned push on there last.
 * Turning it on again in the same browser was refused (no update policy for the upsert),
 * and a second person's sign-up on a shared browser left the first person's row behind,
 * so the first person's notices kept arriving there.
 * 20270115120600_push_subscription_one_owner.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const endpoint = `https://push.example.test/e2-${Date.now()}`
const row = (employeeId, auth = "a1") => ({ employee_id: employeeId, endpoint, p256dh: "key", auth })
const owners = async () => {
    const { data, error } = await serviceClient().from("push_subscriptions").select("employee_id, auth").eq("endpoint", endpoint)
    if (error) throw error
    return data
}

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120600_push_subscription_one_owner.sql", "utf8"))
    await ensureCastLoaded()
})

afterAll(async () => {
    await serviceClient().from("push_subscriptions").delete().eq("endpoint", endpoint)
})

describe("one owner per browser for push (E2)", () => {
    it("lets someone turn push on again in the same browser", async () => {
        const me = await clientFor("dealOwner")
        expect((await me.from("push_subscriptions").upsert(row(ids.dealOwner), { onConflict: "employee_id,endpoint" })).error).toBeNull()
        const again = await me.from("push_subscriptions").upsert(row(ids.dealOwner, "a2"), { onConflict: "employee_id,endpoint" })
        expect(again.error).toBeNull()
        expect(await owners()).toEqual([{ employee_id: ids.dealOwner, auth: "a2" }])
    })

    it("hands the browser to the next person who turns push on there", async () => {
        const next = await clientFor("outsider")
        const { error } = await next.from("push_subscriptions").upsert(row(ids.outsider), { onConflict: "employee_id,endpoint" })
        expect(error).toBeNull()
        expect(await owners()).toEqual([{ employee_id: ids.outsider, auth: "a1" }])
    })

    it("still lets no one write another person's row", async () => {
        const other = await clientFor("dealOwner")
        const { error } = await other.from("push_subscriptions").update({ auth: "x" }).eq("endpoint", endpoint).select()
        expect(error).toBeNull()
        expect(await owners()).toEqual([{ employee_id: ids.outsider, auth: "a1" }])
    })
})
