import { beforeEach, describe, expect, it } from "vitest"
import { CostingRuleError, SUGGESTION_FILES_BUCKET, costingMatrixService } from "./costingMatrixService"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"
import { stubCostingMatrixRpcs } from "@/test/stubs/costingMatrixRpc"
import { stubRpc } from "@/test/msw/server"
import { storageObjects } from "@/test/msw/storage"
import { COSTING_TIER } from "@/constants/costing"

/** Suggested numbers (#1993) through the service. Who may suggest, answer and read is the policy tier's (1993-suggest-number.test.js). */
describe("suggested numbers", () => {
  const PART = "costing_component_costs"
  const rowId = "00000000-0000-4000-8000-000000000001"
  const figure = { table: PART, rowId, column: "acquire_unit" }
  let person
  let opportunity
  let matrix

  beforeEach(() => {
    person = makeEmployee({ name: "Sample Sales" })
    opportunity = makeOpportunity({ registered_by: person.id, deal_owner_id: person.id })
    matrix = db.seed("costing_matrices", { opportunity_id: opportunity.id })
  })

  const seed = (over) => db.seed("costing_suggestions", { matrix_id: matrix.id, table_name: PART, row_id: rowId, column_name: "acquire_unit", amount: 90, reason: "Why", suggested_by: person.id, ...over })

  it("reads the open ones with the sheet, newest first", async () => {
    stubCostingMatrixRpcs({ tier: COSTING_TIER.CLOSED_BOOK, bands: ["purchasing"] })
    seed({ amount: 90, suggested_at: "2026-12-28T01:00:00Z" })
    seed({ amount: 95, suggested_at: "2026-12-29T01:00:00Z" })
    seed({ amount: 80, state: "kept" })
    const read = await costingMatrixService.get(opportunity.id)
    expect(read.suggestions.map((s) => Number(s.amount))).toEqual([95, 90])
  })

  it("asks for none for a Stage Participant, who is sent no figure", async () => {
    stubCostingMatrixRpcs({ tier: COSTING_TIER.PARTICIPANT, bands: [] })
    seed({})
    expect((await costingMatrixService.get(opportunity.id)).suggestions).toBeUndefined()
  })

  it("sends the figure, the number and the reason", async () => {
    let sent
    stubRpc("costing_suggest", (args) => {
      sent = args
      return "s1"
    })
    await costingMatrixService.suggestNumber(figure, { amount: 4500, reason: "Lower quote" }, person.id)
    expect(sent).toEqual({ p_table: PART, p_row: rowId, p_column: "acquire_unit", p_amount: 4500, p_reason: "Lower quote", p_file_path: null, p_file_name: null })
  })

  it("puts the file in the private bucket, under the person's own folder", async () => {
    let sent
    stubRpc("costing_suggest", (args) => {
      sent = args
      return "s1"
    })
    await costingMatrixService.suggestNumber(figure, { amount: 4500, reason: "Lower quote", file: new File(["x"], "my quote.pdf", { type: "application/pdf" }) }, person.id)
    expect(sent.p_file_name).toBe("my quote.pdf")
    expect(sent.p_file_path).toMatch(new RegExp(`^${person.id}/[0-9a-f-]+-my_quote\\.pdf$`))
    expect(storageObjects.has(`${SUGGESTION_FILES_BUCKET}/${sent.p_file_path}`)).toBe(true)
    expect(await costingMatrixService.suggestionFileUrl({ file_path: sent.p_file_path, file_name: sent.p_file_name })).toContain(SUGGESTION_FILES_BUCKET)
  })

  it("asks for the reason before it uploads anything", async () => {
    const before = storageObjects.size
    await expect(costingMatrixService.suggestNumber(figure, { amount: 1, reason: "  ", file: new File(["x"], "a.pdf") }, person.id)).rejects.toThrow("Write why.")
    expect(storageObjects.size).toBe(before)
  })

  it("answers with the figure the owner saw, and says the database's refusal in words", async () => {
    const calls = []
    stubRpc("costing_suggestion_keep", (args) => {
      calls.push(args)
      return null
    })
    await costingMatrixService.keepSuggestion("s1")
    stubRpc("costing_suggestion_use", (args) => {
      calls.push(args)
      throw { pgrst: { code: "22023", message: "costing_suggest: the figure has changed. Look at it again", details: null, hint: null }, status: 400 }
    })
    const refused = await costingMatrixService.useSuggestion("s2", 5000).catch((e) => e)
    expect(calls).toEqual([{ p_id: "s1" }, { p_id: "s2", p_seen: 5000 }])
    expect(refused).toBeInstanceOf(CostingRuleError)
    expect(refused.message).toBe("The figure has changed. Look at it again.")
  })
})
