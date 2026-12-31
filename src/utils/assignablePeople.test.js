import { describe, expect, it } from "vitest"
import { assignableOptions, assignablePeople } from "./assignablePeople"

const ana = { id: "1", name: "Ana Reyes", department: "Sales" }
const boss = { id: "2", name: "Sam Boss", department: "Admin", accessRights: { super_admin: "full" } }
const former = { id: "3", name: "Former Colleague", department: "Sales", is_deleted: true }

describe("who can be given work", () => {
  it("is everyone still here, Super Admins included", () => {
    expect(assignablePeople([boss, former, ana]).map((p) => p.name)).toEqual(["Sam Boss", "Ana Reyes"])
  })

  it("gives picker options by name", () => {
    expect(assignableOptions([boss, former, ana])).toEqual([
      { value: "1", label: "Ana Reyes", department: "Sales" },
      { value: "2", label: "Sam Boss", department: "Admin" },
    ])
  })

  it("copes with a list that has not loaded", () => {
    expect(assignableOptions(undefined)).toEqual([])
  })
})
