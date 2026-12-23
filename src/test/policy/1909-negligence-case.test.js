/**
 * Filing, answering and withdrawing a Negligence Case, and who can read one (#1909, spec #1898).
 * Deciding is in 1909-approval-negligence-case.test.js. 20270130200000_1909_negligence_case.sql
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { BUCKET, TYPE, canOpen, day, negligenceFixture, rpc, upload } from "./support/negligence.js"

const svc = () => serviceClient()
const TABLES = ["commission_negligence_cases", "commission_negligence_case_people", "commission_negligence_case_files", "commission_negligence_case_events"]
/** On the same SOR, or in its Deal Team, or heading another department on it, or none of these. */
const OUTSIDERS = ["stageParticipant", "dealOwner", "support", "head", "outsider", "ordinary", "leaveManager"]
let fx

beforeAll(async () => {
    await ensureCastLoaded()
    fx = await negligenceFixture(await useCommissionSetup())
})
beforeEach(async () => {
    await fx.clear()
    await setFinalApprovers("ipasSigner", "warehouse")
})
afterAll(() => fx.teardown())

const daily = () => ok(svc().rpc("commission_negligence_daily"), "daily")

describe("filing", () => {
    it("takes a case from HR for anyone and from a head for their own department only", async () => {
        expect((await fx.file({ by: "hr", department: "sales", about: "support" })).error).toBeNull()
        expect((await fx.file({ by: "logistics" })).error).toBeNull()
        expect((await fx.file({ by: "head", department: "sales", about: "support" })).error).toBeNull()
        for (const by of ["head", "technical", "stageParticipant", "dealOwner", "superAdmin", "ipasSigner", "finance", "ordinary"]) {
            expect((await fx.file({ by })).error?.code, by).toBe("42501")
        }
        expect((await fx.file({ by: "logistics", department: "sales", about: "support" })).error?.code).toBe("42501")
    })

    it("refuses a case without proof, without a description, or with a level that is not one", async () => {
        for (const files of [[], null]) expect((await fx.file({ files })).error?.message).toMatch(/Attach proof/)
        for (const description of [null, "", "   "]) expect((await fx.file({ description })).error?.message).toMatch(/Say what happened/)
        expect((await fx.file({ level: "huge" })).error?.message).toMatch(/Pick a level/)
        expect((await svc().from("commission_negligence_cases").select("id")).data).toEqual([])
    })

    it("takes today as the day it happened, and not tomorrow", async () => {
        expect((await fx.file({ happenedOn: day(0) })).error).toBeNull()
        expect((await fx.file({ happenedOn: day(1) })).error?.message).toMatch(/cannot be in the future/)
        expect((await fx.file({ happenedOn: null })).error?.message).toMatch(/Pick the day/)
    })

    it("names only someone with a share in that department on that SOR", async () => {
        expect((await fx.file({ about: "support" })).error?.message).toMatch(/no share in this department/)
        expect((await fx.file({ department: "finance_accounting", about: null })).error?.message).toMatch(/Nobody has/)
        const id = await fx.filed({ about: null })
        const { data } = await svc().from("commission_negligence_case_people").select("employee_id").eq("case_id", id)
        expect(data.map((p) => p.employee_id).sort()).toEqual(["logistics", "technical", "stageParticipant", "warehouse"].map((k) => ids[k]).sort())
    })

    it("takes only a file the filer uploaded, and lends none to a second case", async () => {
        const theirs = await upload("technical")
        expect((await fx.file({ files: [theirs] })).error?.message).toMatch(/did not upload/)
        expect((await fx.file({ files: [{ path: `${ids.hr}/nothing-here.pdf`, name: "x.pdf" }] })).error?.message).toMatch(/did not upload/)
        const mine = await upload("hr")
        expect((await fx.file({ files: [mine] })).error).toBeNull()
        expect((await fx.file({ files: [mine] })).error?.message).toMatch(/did not upload/)
        // And nobody puts a file in someone else's folder.
        const { error } = await (await clientFor("technical")).storage.from(BUCKET).upload(`${ids.hr}/planted.pdf`, new Uint8Array([1]))
        expect(error).not.toBeNull()
    })

    it("refuses an SOR that earns no commission, and an open bid the filer cannot see", async () => {
        await fx.setSor({ contract_date: null })
        expect((await fx.file({ by: "hr" })).error?.code).toBe("42501")
        // The head has a share, so they see its commission.
        expect((await fx.file({ by: "logistics" })).error).toBeNull()
        await fx.setSor({ contract_date: "2026-02-10", is_retail: true })
        expect((await fx.file({ by: "logistics" })).error?.code).toBe("42501")
        await fx.setSor({ is_retail: false })
    })

    it("offers the departments and people the filer may name, and nothing to anyone else", async () => {
        expect((await fx.list("logistics")).files.map((d) => [d.name, d.people.map((p) => p.id).sort()])).toEqual([
            ["Operations", ["logistics", "technical", "stageParticipant", "warehouse"].map((k) => ids[k]).sort()],
        ])
        expect((await fx.list("hr")).files.map((d) => d.name)).toEqual(["Operations", "Sales"])
        for (const key of ["technical", "stageParticipant", "superAdmin", "outsider"]) expect((await fx.list(key)).files, key).toEqual([])
    })

    it("tells the person named at once, with the last day and without the level", async () => {
        const id = await fx.filed({ level: "critical" })
        const [notice, ...others] = await fx.notices(id, "NEGLIGENCE_CASE_FILED")
        expect(others).toEqual([])
        expect(notice.recipient_id).toBe(ids.technical)
        expect(`${notice.title} ${notice.message}`).not.toMatch(/critical|negligen|technical/i)
        expect((await fx.view("technical", id)).data).toMatchObject({ answerUntil: day(5), daysLeft: 5, canAnswer: true })
    })
})

describe("answering", () => {
    it("takes an answer on the fifth day after filing, and not on the sixth", async () => {
        const id = await fx.filed()
        await fx.agedBy(id, 5)
        expect((await fx.view("technical", id)).data).toMatchObject({ daysLeft: 0, canAnswer: true })
        expect((await fx.answer("technical", id)).error).toBeNull()

        const late = await fx.filed()
        await fx.agedBy(late, 6)
        expect((await fx.answer("technical", late)).error?.message).toMatch(/time to answer ended/)
    })

    it("takes one answer, with files, only from the person named", async () => {
        const id = await fx.filed()
        for (const who of ["hr", "logistics", "ipasSigner"]) expect((await fx.answer(who, id)).error?.code, who).toBe("42501")
        expect((await fx.answer("stageParticipant", id)).error?.code).toBe("P0002")
        expect((await fx.answer("technical", id, "  ")).error?.message).toMatch(/Write your side/)
        expect((await fx.answer("technical", id, "I was not on site.", [await upload("technical", "roster.pdf")])).error).toBeNull()
        expect((await fx.answer("technical", id)).error?.message).toMatch(/already answered/)
        const { data } = await fx.view("hr", id)
        expect(data.people).toMatchObject([{ answer: "I was not on site.", files: [{ name: "roster.pdf" }] }])
        expect(data.status).toBe("deciding")
    })

    it("waits for everyone named in a case on the whole department", async () => {
        const id = await fx.filed({ department: "sales", about: null })
        for (const who of ["dealOwner", "support"]) expect((await fx.answer(who, id)).error).toBeNull()
        expect((await fx.row(id)).status).toBe("answering")
        expect((await fx.answer("head", id)).error).toBeNull()
        expect((await fx.row(id)).status).toBe("deciding")
    })

    it("reminds whoever has not answered the day before the last day, once", async () => {
        const id = await fx.filed({ department: "sales", about: null })
        await fx.answer("support", id)
        await fx.agedBy(id, 3)
        await daily()
        expect(await fx.notices(id, "NEGLIGENCE_CASE_REMINDER")).toEqual([])
        await fx.agedBy(id, 4)
        await daily()
        await daily()
        const sent = await fx.notices(id, "NEGLIGENCE_CASE_REMINDER")
        expect(sent.map((n) => n.recipient_id).sort()).toEqual([ids.dealOwner, ids.head].sort())
        expect(sent[0].message).toMatch(/is tomorrow/)
    })

    it("goes to the Final Approvers the morning after the last day, not on it", async () => {
        const id = await fx.filed()
        await fx.agedBy(id, 5)
        await daily()
        expect((await fx.row(id)).status).toBe("answering")
        await fx.agedBy(id, 6)
        await daily()
        expect((await fx.row(id)).status).toBe("deciding")
        expect((await fx.notices(id, "NEGLIGENCE_CASE_NEEDED")).map((n) => n.recipient_id)).toEqual([ids.ipasSigner])
    })
})

describe("withdrawing", () => {
    it("is for whoever filed it, with a reason, and tells the person named", async () => {
        const id = await fx.filed({ by: "logistics" })
        const withdraw = (who, reason = "Wrong person.") => rpc(who, "commission_withdraw_negligence_case", { p_case_id: id, p_reason: reason })
        for (const who of ["hr", "technical", "superAdmin"]) expect((await withdraw(who)).error?.code, who).toBe("42501")
        expect((await withdraw("stageParticipant")).error?.code).toBe("P0002")
        expect((await withdraw("logistics", " ")).error?.message).toMatch(/Say why/)
        expect((await withdraw("logistics")).error).toBeNull()
        expect((await withdraw("logistics")).error?.message).toMatch(/already closed/)
        expect((await fx.view("technical", id)).data).toMatchObject({ status: "withdrawn", canAnswer: false })
        expect((await fx.notices(id, "NEGLIGENCE_CASE_WITHDRAWN")).map((n) => n.recipient_id)).toEqual([ids.technical])
        expect((await fx.answer("technical", id)).error?.message).toMatch(/withdrawn/)
        expect(await fx.decided("operations", "technical")).toEqual([])
    })

    it("closes the Approval that waits, and stops once it is decided", async () => {
        const id = await fx.waiting()
        await ok(rpc("hr", "commission_withdraw_negligence_case", { p_case_id: id, p_reason: "Filed twice." }), "withdrawing")
        expect((await fx.decide("ipasSigner", id)).error?.message).toMatch(/withdrawn/)
        expect((await rpc("ipasSigner", "approval_waiting_for_me", { p_type: TYPE })).data).toEqual([])
        expect((await rpc("ipasSigner", "approval_for_record", { p_type: TYPE, p_record: id })).data.state).toBe("cancelled")

        for (const outcome of ["approved", "declined"]) {
            const closed = await fx.waiting()
            await ok(fx.decide("ipasSigner", closed, outcome), "deciding")
            expect((await rpc("hr", "commission_withdraw_negligence_case", { p_case_id: closed, p_reason: "x" })).error?.message).toMatch(/already closed/)
        }
    })
})

describe("who can read a case", () => {
    it("the person named, who filed it, their head, HR, both Final Approvers and the full view", async () => {
        const id = await fx.filed({ by: "logistics" })
        const readers = ["technical", "logistics", "hr", "ipasSigner", "warehouse", "superAdmin", "finance"]
        for (const key of readers) {
            expect((await fx.view(key, id)).data?.id, key).toBe(id)
            expect((await fx.list(key)).cases.map((c) => c.id), key).toEqual([id])
        }
        // Everyone else in the company: the same answers as for an id that does not exist.
        const unknown = await fx.view("ordinary", crypto.randomUUID())
        for (const key of CAST_KEYS.filter((k) => !readers.includes(k) && k !== "deleted")) {
            const { data, error } = await fx.view(key, id)
            expect(data, key).toBeNull()
            expect(error, key).toEqual(unknown.error)
            expect((await fx.list(key)).cases, key).toEqual([])
        }
        for (const fn of ["commission_negligence_case", "commission_answer_negligence_case", "commission_withdraw_negligence_case"]) {
            expect((await anonymousClient().rpc(fn, { p_case_id: id, ...(fn.includes("answer") && { p_answer: "x" }), ...(fn.includes("withdraw") && { p_reason: "x" }) })).error, fn).toBeTruthy()
        }
    })

    it("keeps reading for the filer after they stop being the head, and ends the head's with the position", async () => {
        const byHead = await fx.filed({ by: "logistics" })
        const byHr = await fx.filed({ by: "hr" })
        await sql().query("update public.commission_positions set is_manager = false where name = 'Site Lead'")
        expect((await fx.view("logistics", byHead)).error).toBeNull()
        expect((await fx.view("logistics", byHr)).error?.code).toBe("P0002")
        await sql().query("update public.commission_positions set is_manager = true where name = 'Site Lead'")
    })

    it("shows each person in a whole-department case their own answer, and only that the others answered", async () => {
        const id = await fx.filed({ department: "sales", about: null })
        const file = await upload("support")
        await ok(fx.answer("support", id, "I was on leave.", [file]), "answer")
        const { data } = await fx.view("dealOwner", id)
        const other = data.people.find((p) => p.employee.id === ids.support)
        expect(other.answeredAt).toBeTruthy()
        expect(other).not.toHaveProperty("answer")
        expect(other).not.toHaveProperty("files")
        expect(JSON.stringify(data)).not.toMatch(/on leave/)
        expect(await canOpen("dealOwner", file.path)).toBe(false)
        for (const key of ["support", "head", "hr", "ipasSigner"]) {
            expect((await fx.view(key, id)).data.people.find((p) => p.employee.id === ids.support).answer, key).toBe("I was on leave.")
            expect(await canOpen(key, file.path), key).toBe(true)
        }
    })

    it("opens the proof for the case's readers only, by signed link from a private bucket", async () => {
        const proof = await upload("hr")
        await fx.filed({ files: [proof] })
        expect((await svc().storage.getBucket(BUCKET)).data.public).toBe(false)
        for (const key of ["technical", "logistics", "hr", "ipasSigner", "warehouse", "finance"]) expect(await canOpen(key, proof.path), key).toBe(true)
        for (const key of OUTSIDERS) {
            expect(await canOpen(key, proof.path), key).toBe(false)
            const storage = (await clientFor(key)).storage.from(BUCKET)
            expect((await storage.download(proof.path)).data, key).toBeNull()
            expect((await storage.list(ids.hr)).data ?? [], key).toEqual([])
        }
        expect((await fetch(svc().storage.from(BUCKET).getPublicUrl(proof.path).data.publicUrl)).ok).toBe(false)
    })

    it("leaves a co-worker on the same SOR no sign that there is one", async () => {
        const seen = async (key) => ({
            view: (await rpc(key, "commission_sor_view", { p_opportunity_id: fx.sor })).data,
            list: await fx.list(key),
            person: (await rpc(key, "commission_person")).data,
            waiting: (await rpc(key, "approval_waiting_for_me")).data?.filter((r) => r.type_key === TYPE),
            count: (await rpc(key, "approval_waiting_count", { p_type: TYPE })).data,
        })
        const count = async (table) => (await svc().from(table).select("id", { count: "exact", head: true })).count
        const SHARED = ["system_audit_logs", "commission_release_events", "commission_change_log", "sales_opportunity_logs", "revenue_activity_logs"]
        const before = {}
        for (const key of OUTSIDERS) before[key] = await seen(key)
        const lines = await Promise.all(SHARED.map(count))

        const id = await fx.waiting({ level: "critical" })
        await ok(fx.decide("ipasSigner", id), "deciding")

        for (const key of OUTSIDERS) {
            expect(await seen(key), key).toEqual(before[key])
            expect((await rpc(key, "approval_for_record", { p_type: TYPE, p_record: id })).data, key).toBeNull()
            const client = await clientFor(key)
            for (const table of ["approvals", "approval_answers"]) expect((await client.from(table).select("*")).data ?? [], `${key} ${table}`).toEqual([])
            expect((await client.from("notifications").select("id").eq("reference_id", id)).data, key).toEqual([])
        }
        expect(await Promise.all(SHARED.map(count)), "shared history").toEqual(lines)
        const { data: told } = await svc().from("notifications").select("recipient_id").eq("reference_id", id)
        expect(told.filter((n) => OUTSIDERS.some((key) => ids[key] === n.recipient_id))).toEqual([])
    })

    it("closes the tables to everyone, readers too", async () => {
        const id = await fx.filed()
        for (const key of ["stageParticipant", "technical", "hr", "superAdmin"]) {
            const client = await clientFor(key)
            for (const table of TABLES) {
                expect((await client.from(table).select("*")).error?.code, `${key} ${table}`).toBe("42501")
                expect((await client.from(table).delete().not("case_id", "is", null)).error, `${key} ${table}`).toBeTruthy()
            }
            expect((await client.from("commission_negligence_cases").update({ status: "dismissed" }).eq("id", id)).error?.code, key).toBe("42501")
        }
    })
})

describe("the case's history", () => {
    it("has a line for every step, with who and when", async () => {
        const id = await fx.filed({ by: "logistics", level: "critical" })
        await ok(fx.answer("technical", id), "answer")
        await ok(fx.decide("ipasSigner", id, "approved", "Clear."), "decide")
        await ok(rpc("logistics", "commission_withdraw_negligence_case", { p_case_id: id, p_reason: "Mixed up two SORs." }), "withdraw")
        expect((await fx.events(id)).map((e) => [e.action, e.actor_id, e.reason])).toEqual([
            ["filed", ids.logistics, null],
            ["answered", ids.technical, null],
            ["decided", ids.ipasSigner, "Clear."],
            ["withdrawn", ids.logistics, "Mixed up two SORs."],
        ])
        const { data } = await fx.view("technical", id)
        expect(data.history.map((h) => h.by.name)).toEqual(["Logistics Staff", "TCA Technical", "IPAS Signer", "Logistics Staff"])

        const unanswered = await fx.filed()
        await fx.agedBy(unanswered, 4)
        await daily()
        await fx.agedBy(unanswered, 6)
        await daily()
        expect((await fx.events(unanswered)).map((e) => [e.action, e.actor_id])).toEqual([["filed", ids.hr], ["reminded", null], ["time_over", null]])
    })
})
