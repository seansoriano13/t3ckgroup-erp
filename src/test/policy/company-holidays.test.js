/**
 * Company holidays: the database rules.
 *
 * Everyone signed in reads the list, HR and Super Admin change it, and the Calendar's one read
 * (calendar_entries) gives each holiday as an all-day HOLIDAY entry. The 2027 list from HR's
 * memo 2026-37 is already there.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ensureCastLoaded, clientFor } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const DAY = "2031-05-14"
const added = []

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("company_holidays").delete().like("name", `${MARKER}%`)
})

const tryAdd = async (who, over = {}) =>
    (await clientFor(who))
        .from("company_holidays")
        .insert({ holiday_date: DAY, name: `${MARKER} ${who} day`, kind: "REGULAR", ...over })
        .select("id")

describe("company holidays", () => {
    it("has the 2027 list from HR's memo, which everyone signed in can read", async () => {
        const { data, error } = await (await clientFor("ordinary"))
            .from("company_holidays")
            .select("holiday_date, name, kind, region")
            .gte("holiday_date", "2027-01-01")
            .lte("holiday_date", "2027-12-31")
        expect(error).toBeNull()
        const byDay = Object.fromEntries(data.filter((h) => !h.region).map((h) => [h.holiday_date, h]))
        expect(byDay["2027-01-01"]).toMatchObject({ name: "New Year's Day", kind: "REGULAR" })
        expect(byDay["2027-12-31"]).toMatchObject({ kind: "SPECIAL_NON_WORKING" })
        expect(byDay["2027-02-25"]).toMatchObject({ kind: "SPECIAL_WORKING" })
        expect(data.filter((h) => h.region === "Palawan")).toHaveLength(3)
    })

    it("lets HR add a holiday and stops an ordinary employee", async () => {
        const hr = await tryAdd("hr")
        expect(hr.error).toBeNull()
        added.push(hr.data[0].id)

        const ordinary = await tryAdd("ordinary", { holiday_date: "2031-05-15" })
        expect(ordinary.error).not.toBeNull()
    })

    it("refuses a second holiday on the same day for the same place", async () => {
        const again = await tryAdd("superAdmin", { name: `${MARKER} twice` })
        expect(again.error?.code).toBe("23505")
    })

    it("stops an ordinary employee from changing or removing one", async () => {
        const client = await clientFor("ordinary")
        await client.from("company_holidays").update({ name: `${MARKER} renamed` }).eq("id", added[0])
        await client.from("company_holidays").delete().eq("id", added[0])
        const { data } = await svc().from("company_holidays").select("name").eq("id", added[0]).single()
        expect(data.name).toBe(`${MARKER} hr day`)
    })

    it("shows each holiday on the Calendar as an all-day entry", async () => {
        const { data, error } = await (await clientFor("ordinary")).rpc("calendar_entries", {
            p_from: DAY,
            p_to: DAY,
            p_include_pending: false,
        })
        expect(error).toBeNull()
        const holiday = data.find((e) => e.kind === "HOLIDAY")
        expect(holiday).toMatchObject({ manila_date: DAY, all_day: true, title: `${MARKER} hr day` })
        expect(holiday.details).toMatchObject({ holiday_kind: "REGULAR", region: null })
    })
})
