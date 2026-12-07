/**
 * Packing Lists are retired (#1539, spec #1534). The database refuses a new one, from every door,
 * and says so in words. The rows already saved stay.
 *
 * `warehouse` is on the Warehouse list and `outsider` holds Purchasing access: the two people who used
 * to be allowed to make one.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    const { error } = await svc()
        .from("ipas_signer_lists")
        .upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (error) throw new Error(`Seeding the Warehouse list: ${error.message}`)
})

afterAll(async () => {
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("a new Packing List", () => {
    it("is refused to the Warehouse list and to Purchasing, in words", async () => {
        const sor = await makeSor({ registeredBy: ids.outsider, dealOwnerId: ids.dealOwner })
        for (const who of ["warehouse", "outsider"]) {
            const made = await rpc(who, "packing_list_create", { p_opportunity_id: sor, p_odoo_delivery_ref: null })
            expect(made.error?.message, who).toContain("Packing Lists are no longer used")
        }
    })

    it("is refused to the service role too, so no script can add one", async () => {
        const sor = await makeSor({ registeredBy: ids.outsider, dealOwnerId: ids.dealOwner })
        const { error } = await svc().from("packing_lists").insert({ opportunity_id: sor, created_by: ids.outsider })
        expect(error?.message).toContain("Packing Lists are no longer used")
    })

    it("leaves the saved Packing Lists in place", async () => {
        const { error } = await svc().from("packing_lists").select("id").limit(1)
        expect(error).toBeNull()
    })
})
