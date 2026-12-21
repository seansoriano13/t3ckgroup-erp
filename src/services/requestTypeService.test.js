import { describe, expect, it } from "vitest"
import { isPickableType, requestTypeService } from "./requestTypeService"
import { db } from "@/test/db/store"

/**
 * A Purchase Request's types are a list the business edits (Settings > Purchasing > Request types). The service
 * keeps it tidy (no empty or long names, no two types that differ only by case, new ones go last) and never
 * deletes. Project is the SOR type: never something a person picks.
 */
const seedTypes = () =>
  db.seed("purchase_request_types", [
    { key: "project", label: "Project", sort: 10, active: true },
    { key: "direct", label: "Direct", sort: 20, active: true },
    { key: null, label: "Repairs", sort: 30, active: false },
  ])

describe("requestTypeService", () => {
  it("lists the types in display order, switched-off ones included", async () => {
    db.seed("purchase_request_types", [
      { key: null, label: "Repairs", sort: 30, active: false },
      { key: "project", label: "Project", sort: 10, active: true },
      { key: "direct", label: "Direct", sort: 20, active: true },
    ])

    expect((await requestTypeService.list()).map((t) => t.label)).toEqual(["Project", "Direct", "Repairs"])
  })

  it("adds a type at the end of the list, switched on and with no key", async () => {
    seedTypes()

    const added = await requestTypeService.add("  Office supplies ")

    expect(added).toMatchObject({ label: "Office supplies", sort: 40, active: true })
    expect(added.key ?? null).toBeNull()
    expect((await requestTypeService.list()).map((t) => t.label)).toEqual(["Project", "Direct", "Repairs", "Office supplies"])
  })

  it("refuses an empty name and one longer than 40 characters", async () => {
    seedTypes()
    await expect(requestTypeService.add("   ")).rejects.toThrow("Type the type's name.")
    await expect(requestTypeService.add("x".repeat(41))).rejects.toThrow("40 characters or fewer")
  })

  it("refuses a type that is already there, ignoring case and spaces", async () => {
    seedTypes()
    await expect(requestTypeService.add(" DIRECT ")).rejects.toThrow('"Direct" is already on the list.')
  })

  it("renames a type, and refuses a name another type has", async () => {
    seedTypes()
    const [project, direct] = await requestTypeService.list()

    await requestTypeService.rename(project.id, "From an SOR")
    await expect(requestTypeService.rename(direct.id, "from an sor")).rejects.toThrow('"From an SOR" is already on the list.')

    expect((await requestTypeService.list()).map((t) => t.label)).toEqual(["From an SOR", "Direct", "Repairs"])
  })

  it("switches a type off and on without deleting it", async () => {
    seedTypes()
    const [, direct] = await requestTypeService.list()

    expect((await requestTypeService.setActive(direct.id, false)).active).toBe(false)
    expect((await requestTypeService.list()).map((t) => t.label)).toContain("Direct")
    expect((await requestTypeService.setActive(direct.id, true)).active).toBe(true)
  })

  it("puts the types in the order given, and keeps any not named after them", async () => {
    seedTypes()
    const [project, direct, repairs] = await requestTypeService.list()

    await requestTypeService.reorder([repairs.id, direct.id])

    const after = await requestTypeService.list()
    expect(after.map((t) => t.label)).toEqual(["Repairs", "Direct", "Project"])
    expect(after.map((t) => t.sort)).toEqual([10, 20, 30])
    expect(after.find((t) => t.id === project.id)).toBeTruthy()
  })

  it("never offers Project for a person to pick", () => {
    expect(isPickableType({ key: "project" })).toBe(false)
    expect(isPickableType({ key: "direct" })).toBe(true)
    expect(isPickableType({ key: null })).toBe(true)
  })
})
