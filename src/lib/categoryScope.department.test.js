import { describe, it, expect } from "vitest"
import { categoryMatchesUnit } from "./categoryScope"

// "Super Admin" became Executive (#1851). HR moves people one at a time.
describe("categoryMatchesUnit while people move to Executive", () => {
  const cat = { category_id: "ADM-1", description: "Board work", department: "EXECUTIVE" }

  it("gives an Executive category to someone not yet moved", () => {
    expect(categoryMatchesUnit(cat, "SUPER ADMIN", "")).toBe(true)
  })

  it("does not give it to another department", () => {
    expect(categoryMatchesUnit(cat, "ADMIN", "")).toBe(false)
  })
})
