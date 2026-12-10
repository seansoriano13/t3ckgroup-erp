/**
 * Security hotfix (GHSA-ch89-2q74-xcwc, A1): only signed-in people can read
 * the employee list.
 *
 *   a signed-out visitor (public key only) reads no rows and counts none
 *   a signed-in ordinary employee still reads colleagues' rows, as before
 *
 * Seam A: assertions go through real anon-key clients, never the service role.
 */
import { describe, it, expect, beforeAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"

beforeAll(async () => {
    await ensureCastLoaded()
})

describe("employees: read only when signed in", () => {
    it("a signed-out visitor reads no employee rows", async () => {
        const { data, error } = await anonymousClient().from("employees").select("id, email, name")
        expect(error).toBeNull()
        expect(data).toEqual([])
    })

    it("a signed-out visitor cannot count employee rows either", async () => {
        const { count, error } = await anonymousClient()
            .from("employees")
            .select("id", { count: "exact", head: true })
        expect(error).toBeNull()
        expect(count).toBe(0)
    })

    it("a signed-in ordinary employee still reads colleagues' rows", async () => {
        const client = await clientFor("ordinary")
        const { data, error } = await client
            .from("employees")
            .select("id")
            .in("id", [ids.ordinary, ids.outsider, ids.dealOwner])
        expect(error).toBeNull()
        expect(data.map((r) => r.id).sort()).toEqual([ids.ordinary, ids.outsider, ids.dealOwner].sort())
    })
})
