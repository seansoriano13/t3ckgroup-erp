import { describe, it, expect } from "vitest"
import { callOnce, compareRuns, fingerprint, RIGHTS, policyExpression, summarize, targetRefusal } from "../../../scripts/lib/accessCheck.mjs"
import { OLD_SWITCHES, rightsOfOldRow } from "../../../scripts/lib/accessGroups.mjs"
import { takeRun } from "../../../scripts/lib/accessRun.mjs"

// pnpm access:run / access:compare (#1833): the proof that nobody's access changed.

const person = (id, name, rights, tables) => ({ id, name, rights, tables })
const run = (people, tables = null) => ({ people, tables })
const can = (read, insert = false, update = 0, remove = 0) => ({ read, insert, update, delete: remove })

describe("compareRuns", () => {
  const before = run([person("1", "Ana", { finance: "full" }, { "public.a": can(3) })], { "public.a": 3 })

  it("finds nothing when nothing changed", () => {
    const after = run([person("1", "Ana", { finance: "full" }, { "public.a": can(3) })], { "public.a": 3 })
    expect(compareRuns(before, after)).toEqual({ differences: [], notes: [] })
  })

  it("names the person, the right and both answers", () => {
    const after = run([person("1", "Ana", { finance: "view" }, { "public.a": can(3) })], { "public.a": 3 })
    expect(compareRuns(before, after).differences.map((d) => d.text)).toEqual([
      "Ana, Finance: was Full access, now View only.",
    ])
  })

  it("takes a right one run does not know as no access", () => {
    const first = run([person("1", "Ana", {})])
    const second = run([person("1", "Ana", { hr: "full" })])
    expect(compareRuns(first, second).differences[0].text).toBe("Ana, HR: was no access, now Full access.")
  })

  it("names the table and both answers, and says when the table's own rows moved", () => {
    const after = run([person("1", "Ana", { finance: "full" }, { "public.a": can(4, true) })], { "public.a": 5 })
    expect(compareRuns(before, after).differences.map((d) => d.text)).toEqual([
      "Ana, public.a, rows they can read: was 3, now 4. The table itself went from 3 to 5 rows, so this may be new data.",
      "Ana, public.a, can add rows: was no, now yes.",
    ])
  })

  it("reports people in one run only, and notes tables in one run only", () => {
    const after = run([person("2", "Ben", {}, {})], { "public.b": 0 })
    const { differences, notes } = compareRuns(before, after)
    expect(differences.map((d) => d.text)).toEqual([
      "Ana is only in the first run (no longer active?).",
      "Ben is only in the second run (new, or active again).",
    ])
    expect(notes).toEqual(["public.b is only in the second run.", "public.a is only in the first run."])
  })

  it("compares rights alone against a prod run, and says so", () => {
    const after = run([person("1", "Ana", { finance: "full" })])
    expect(compareRuns(before, after)).toEqual({
      differences: [],
      notes: ["Tables were not compared: at least one run has rights only."],
    })
  })
})

it("summarize counts people without naming them", () => {
  const lines = summarize([
    { person: "Ana", subject: "finance" },
    { person: "Ben", subject: "finance" },
    { person: "Ben", subject: "finance" },
  ])
  expect(lines).toEqual(["  finance: 2 people"])
})

it("reads the old switches of a row from before the engine (prod until 1.101.0, an old seed dump)", () => {
  expect(rightsOfOldRow({ has_finance_flow: true, is_hr: true, has_sales_flow: false, name: "Ana" })).toEqual(["finance", "hr"])
  expect(Object.keys(OLD_SWITCHES)).toEqual(Object.keys(RIGHTS))
})

describe("policyExpression", () => {
  const rule = (cmd, using, check = null, permissive = true) => ({ cmd, using, check, permissive })

  it("lets nothing through without a permissive rule", () => {
    expect(policyExpression([rule("r", "true"), rule("*", "x", null, false)], "delete", "using")).toBe("false")
  })

  it("joins permissive rules with or and restrictive ones with and, FOR ALL included", () => {
    const rules = [rule("w", "a"), rule("*", "b"), rule("w", "c", null, false), rule("d", "other")]
    expect(policyExpression(rules, "update", "using")).toBe("((a) or (b)) and (c)")
  })

  it("uses WITH CHECK, falling back to USING", () => {
    const rules = [rule("a", null, "n"), rule("*", "b")]
    expect(policyExpression(rules, "insert", "check")).toBe("((n) or (b))")
  })
})

it("callOnce wraps only the helpers that take nothing", () => {
  const helpers = new Set(["is_hr", "auth.jwt"])
  expect(callOnce("is_hr() or (email = (auth.jwt() ->> 'email')) or this_is_hr() or other.is_hr() or is_hr(id)", helpers)).toBe(
    "(select is_hr()) or (email = ((select auth.jwt()) ->> 'email')) or this_is_hr() or other.is_hr() or is_hr(id)",
  )
})

describe("where a run may point", () => {
  const prodUrl = "postgresql://postgres.prodref:pw@pooler.example.com:5432/postgres"

  it("never checks tables on prod", () => {
    expect(targetRefusal({ target: "prod", url: prodUrl, wantTables: true })).toContain("never run on prod")
    expect(targetRefusal({ target: "prod", url: prodUrl })).toBeNull()
  })

  it("refuses the prod address under another name", () => {
    expect(targetRefusal({ target: "staging", url: prodUrl.replace("5432", "6543"), prodUrl })).toContain("prod")
    expect(targetRefusal({ target: "local", url: prodUrl })).toContain("127.0.0.1")
  })

  it("takeRun refuses before it connects", async () => {
    await expect(takeRun({ target: "local", url: prodUrl })).rejects.toThrow("127.0.0.1")
  })
})

describe("fingerprint", () => {
  const code = (...people) => fingerprint(run(people))

  it("is the same for the same rights, in any order and with or without the rights nobody holds", () => {
    const switches = code(person("1", "Ana", { hr: "full", sales: "none" }), person("2", "Ben", { sales: "full" }))
    const engine = code(person("2", "Ben", { sales: "full", new_right: "none" }), person("1", "Ana", { sales: "none", hr: "full" }))
    expect(engine).toBe(switches)
  })

  it("moves with a right, a level or a person", () => {
    const codes = [
      code(person("1", "Ana", { hr: "full" })),
      code(person("1", "Ana", { hr: "view" })),
      code(person("1", "Ana", {})),
      code(person("1", "Ana", { hr: "full" }), person("2", "Ben", {})),
    ]
    expect(new Set(codes).size).toBe(4)
  })
})
