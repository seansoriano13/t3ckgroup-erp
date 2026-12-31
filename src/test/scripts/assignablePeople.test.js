import { readdirSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * No list of people to give work to hides Super Admins (src/utils/assignablePeople.js). Five screens each had their
 * own copy of a filter that did, so this reads the source: the pickers must ask the shared rule, and a new "leave the
 * Super Admins out" filter must be named here with its reason.
 */
const SRC = join(process.cwd(), "src")
const read = (file) => readFileSync(join(SRC, file), "utf8")

const PICKERS = [
  "hooks/useLogTaskData.js",
  "pages/tasks/index.jsx",
  "pages/group-tasks/_components/CreateGroupTaskModal.jsx",
  "pages/group-tasks/_components/GroupTaskDetailModal.jsx",
  "pages/group-tasks/templates/_components/TemplateEditorModal.jsx",
]

const MAY_LEAVE_OUT = {
  "pages/hr/management/index.jsx": "HR's own filter by role, where 'Employee' means no special right",
}

const sources = readdirSync(SRC, { recursive: true })
  .map((f) => f.split(sep).join("/"))
  .filter((f) => /\.jsx?$/.test(f) && !/\.test\.jsx?$/.test(f) && !f.startsWith("test/"))

// `!isSuperAdminRow(x)` where x is one of a list being filtered: `(e) => ... !isSuperAdminRow(e)`.
const LEAVES_OUT = /\b(\w+)\b\)?\s*=>(?:(?!=>)[\s\S]){0,400}?!\s*isSuperAdminRow\(\s*\1\s*\)/

describe("Super Admins can be given work", () => {
  it.each(PICKERS)("%s takes its people from the shared rule", (file) => {
    expect(read(file)).toMatch(/assignable(People|Options)\(/)
  })

  it("no other screen drops people from a list for being a Super Admin", () => {
    const found = sources.filter((f) => LEAVES_OUT.test(read(f)) && !(f in MAY_LEAVE_OUT))
    expect(found).toEqual([])
  })

  it("would catch the filter that was there", () => {
    expect("employees\n  .filter((e) => !isSuperAdminRow(e))").toMatch(LEAVES_OUT)
    expect("list.filter((e) => e.id === user.id || !isSuperAdminRow(e))").toMatch(LEAVES_OUT)
    expect("list.filter((e) => isSuperAdminRow(e))").not.toMatch(LEAVES_OUT)
  })
})
