// @vitest-environment node
import { describe, expect, it } from "vitest"
import { cloudinaryFiles, linkRowsSql, linksIn, originalLink } from "../../../scripts/lib/fileSources.mjs"

const BASE = "https://res.cloudinary.com/made-up"
const linked = (value, id = 1) => ({ table: "notes", column: "body", row: { id }, value })

describe("finding Cloudinary links", () => {
  it("reads bare links, links in prose or markdown, and joined lists", () => {
    const a = `${BASE}/image/upload/v1/a.jpg`
    const b = `${BASE}/image/upload/v2/b (2).jpg`.replace(" (2)", "_(2)")
    expect(linksIn(`see ${a}. Then [pic](${b}), and ${a},${b}`)).toEqual([a, b, a, b])
    expect(linksIn(`{"url":"${a}"}`)).toEqual([a])
  })

  it("strips delivery transformations only when certain", () => {
    const original = `${BASE}/image/upload/v7/dir/a.jpg`
    expect(originalLink(`${BASE}/image/upload/c_limit,w_400,q_auto,f_auto/v7/dir/a.jpg?_a=1`)).toBe(original)
    for (const kept of [
      `${BASE}/image/upload/pg_1,c_limit,w_240/v7/dir/a.jpg`, // a page of a PDF: not the original
      `${BASE}/image/upload/w_240/my_folder/a.jpg`, // no version to say where the name starts
      `${BASE}/image/authenticated/s--abc--/w_240/v7/a.jpg`,
    ]) {
      expect(originalLink(kept)).toBe(kept)
    }
    expect(originalLink("https://example.test/v1/a.jpg")).toBeNull()
  })

  it("keeps each original once and records every place that uses it", () => {
    const original = `${BASE}/image/upload/v7/a.jpg`
    const files = cloudinaryFiles([
      linked({ list: [{ url: original }] }, 1),
      linked([`${BASE}/image/upload/w_200/v7/a.jpg`, "https://example.test/x"], 2),
    ])
    expect(files).toHaveLength(1)
    expect(files[0].places.map((p) => p.row.id)).toEqual([1, 2])
  })

  it("quotes table and column names", () => {
    expect(linkRowsSql({ table: "t", column: 'we"ird', key: ["id"] })).toContain('to_jsonb("we""ird")')
  })
})
