// @vitest-environment node
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

// supabase/held-from-prod.list: migrations on staging that production must not run yet.

const SCRIPT = resolve("scripts/ci/hold-migrations.mjs")
let root

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hold-"))
  mkdirSync(join(root, "supabase/migrations"), { recursive: true })
  for (const file of ["20270101000000_a.sql", "20270102000000_b.sql"]) writeFileSync(join(root, "supabase/migrations", file), "select 1;")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const hold = (list, ...folders) => {
  writeFileSync(join(root, "supabase/held-from-prod.list"), list)
  return spawnSync(process.execPath, [SCRIPT, "held", ...folders], { cwd: root, encoding: "utf8" })
}

describe("hold-migrations", () => {
  it("moves a named file out of the migrations and leaves the rest", () => {
    const result = hold("# why\r\n20270102000000_b.sql\r\n")

    expect(result.status).toBe(0)
    expect(readdirSync(join(root, "supabase/migrations"))).toEqual(["20270101000000_a.sql"])
    expect(existsSync(join(root, "held/20270102000000_b.sql"))).toBe(true)
  })

  it("stops, and moves nothing, when a name has no file", () => {
    const result = hold("20270102000000_b.sql\n20270103000000_typo.sql\n")

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("20270103000000_typo.sql")
    expect(readdirSync(join(root, "supabase/migrations"))).toHaveLength(2)
  })

  it("does nothing when the list is empty", () => {
    expect(hold("# nothing waits\n").status).toBe(0)
    expect(readdirSync(join(root, "supabase/migrations"))).toHaveLength(2)
  })

  it("looks in each folder it is given", () => {
    mkdirSync(join(root, "pending"))
    writeFileSync(join(root, "pending/20270103000000_c.sql"), "select 1;")

    expect(hold("20270103000000_c.sql\n", "pending", "supabase/migrations").status).toBe(0)
    expect(readdirSync(join(root, "pending"))).toEqual([])
  })
})

describe("the list and the workflows that go by it", () => {
  const read = (name) => readFileSync(`.github/workflows/${name}`, "utf8").replace(/\r\n/g, "\n")

  it("names only migrations that exist", () => {
    const names = readFileSync("supabase/held-from-prod.list", "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith("#"))
    for (const name of names) expect(existsSync(join("supabase/migrations", name)), name).toBe(true)
  })

  it("holds them back before production's ledger is checked or anything is pushed", () => {
    const steps = read("migrate-prod.yml").split(/\n {6}- /).slice(1)
    const at = (text) => steps.findIndex((step) => step.includes(text))

    expect(at("hold-migrations.mjs")).toBeGreaterThan(at("actions/checkout"))
    expect(at("hold-migrations.mjs")).toBeLessThan(at("db:ledger:check"))
    expect(at("hold-migrations.mjs")).toBeLessThan(at("supabase db push"))
    expect(steps[at("hold-migrations.mjs")]).not.toMatch(/\bif:|continue-on-error/)
  })

  it("rehearses the release, and compares access on production, without them", () => {
    expect(read("cutover-rehearsal.yml")).toContain("hold-migrations.mjs")
    expect(read("access-compare.yml")).toContain("hold-migrations.mjs")
  })
})
