/**
 * The switch, the way back, and the alarm (spec #1508, #1511). 20270101170000_1511_approval_switch.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine, setMode } from "./support/approvalContract.js"

const svc = () => serviceClient()
const modes = async () => Object.values((await svc().rpc("approval_modes")).data)

beforeAll(async () => {
    await ensureCastLoaded()
    await purgeEngine()
})
afterAll(async () => {
    await svc().rpc("approval_go_silent")
    await setMode("request_approval", "off")
    await purgeEngine()
})

describe("The switch and the way back", () => {
    it("sets every type Live when nothing differs, and back to Silent", async () => {
        const live = await svc().rpc("approval_go_live")
        expect(live.error).toBeNull()
        expect((await modes()).every((m) => m === "live")).toBe(true)
        const back = await svc().rpc("approval_go_silent")
        expect(back.error).toBeNull()
        expect((await modes()).every((m) => m === "silent")).toBe(true)
    })

    it("lets nobody but the operator pull the lever, and any signed-in person read the modes", async () => {
        const ordinary = await clientFor("ordinary")
        expect((await ordinary.rpc("approval_go_live")).error).not.toBeNull()
        expect((await ordinary.rpc("approval_go_silent")).error).not.toBeNull()
        expect((await ordinary.rpc("approval_modes")).error).toBeNull()
    })
})

describe("The daily check", () => {
    it("tells Super Admins about a new difference once, not every day", async () => {
        const first = await svc().rpc("approval_agreement_log")
        expect(first.error).toBeNull()
        const again = await svc().rpc("approval_agreement_log")
        expect(again.data).toBe(0)
    })
})
