import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

const filters = ["test:unit", "test:integration", "test:e2e"].flatMap((k) =>
  pkg.scripts[k].replace(/^vitest run\s+/, "").split(/\s+/).filter(Boolean),
)

function walk(dir, out = []) {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) walk(p, out)
    else if (/\.test\.jsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe("test tiers", () => {
  it("every test file (except policy) is reached by a tier script", () => {
    const files = walk("src").filter((f) => !f.startsWith("src/test/policy/"))
    const uncovered = files.filter((f) => !filters.some((x) => f.includes(x)))
    expect(uncovered, `Not in any tier:\n${uncovered.join("\n")}`).toEqual([])
  })
})
