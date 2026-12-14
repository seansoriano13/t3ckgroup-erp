/**
 * #1607: searching for a Reference. A search term goes into a PostgREST filter, so wildcards are escaped
 * and the value is double-quoted: a full IPAS number (TGIPAS_301) is found, and a title with , ( ) or %
 * cannot break the filter.
 */
import { describe, expect, it, vi, beforeEach } from "vitest"

const calls = []
let result = { data: [], error: null }

// One mock only. "@/lib/supabase" is the same file, so a second, empty mock of it
// raced this one and sometimes won ("supabase.from is not a function" in CI).
vi.mock("../lib/supabase", () => {
  const chain = (table) => {
    const q = {
      select: () => q,
      is: () => q,
      eq: () => q,
      order: () => q,
      limit: () => q,
      in: () => q,
      or: (filter) => (calls.push({ table, fn: "or", filter }), q),
      ilike: (col, value) => (calls.push({ table, fn: "ilike", col, value }), q),
      then: (resolve) => resolve(result),
    }
    return q
  }
  return { supabase: { from: chain } }
})

import { groupTaskReferenceService, REFERENCE_KIND } from "./groupTaskReferenceService"

beforeEach(() => {
  calls.length = 0
  result = { data: [], error: null }
})

describe("groupTaskReferenceService.search", () => {
  it("escapes the underscore of a full IPAS number and quotes the value", async () => {
    await groupTaskReferenceService.search(REFERENCE_KIND.IPAS, "TGIPAS_301")
    expect(calls[0].filter).toBe(
      'number.ilike."%TGIPAS\\\\_301%",po_number.ilike."%TGIPAS\\\\_301%",purpose.ilike."%TGIPAS\\\\_301%"',
    )
  })

  it("keeps a title with commas, brackets and a percent inside one quoted value", async () => {
    await groupTaskReferenceService.search(REFERENCE_KIND.PURCHASE_REQUEST, "Rope, 10 (m) 50%")
    expect(calls[0].filter).toBe('pr_number.ilike."%Rope, 10 (m) 50\\\\%%",title.ilike."%Rope, 10 (m) 50\\\\%%"')
  })

  it("escapes a quote in the term", async () => {
    await groupTaskReferenceService.search(REFERENCE_KIND.SOR, 'the "big" one')
    expect(calls[0].filter).toContain('opportunity_no.ilike."%the \\"big\\" one%"')
  })

  it("escapes wildcards in a Canvass number search", async () => {
    await groupTaskReferenceService.search(REFERENCE_KIND.CANVASS, "CV_01")
    expect(calls[0]).toMatchObject({ fn: "ilike", col: "number", value: "%CV\\_01%" })
  })

  it("shows an IPAS as PO number and purpose, whichever exist", async () => {
    result = {
      data: [
        { id: "a", number: "TGIPAS_1", po_number: "PO-9", purpose: "Rope" },
        { id: "b", number: "TGIPAS_2", po_number: null, purpose: "Boots" },
        { id: "c", number: "TGIPAS_3", po_number: null, purpose: null },
      ],
      error: null,
    }
    const rows = await groupTaskReferenceService.search(REFERENCE_KIND.IPAS, "TG")
    expect(rows.map((r) => r.title)).toEqual(["PO-9 · Rope", "Boots", null])
  })

  it("ignores a term shorter than two characters", async () => {
    expect(await groupTaskReferenceService.search(REFERENCE_KIND.IPAS, " a ")).toEqual([])
    expect(calls).toHaveLength(0)
  })
})
