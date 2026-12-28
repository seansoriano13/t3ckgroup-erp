import { inWindow, scrollTo } from "../screen.mjs"
import { as, at, db, people, put, remove, rpc, seed } from "../seed.mjs"
import { mark, sheet } from "./evaluation.mjs"

const action = { label: "Open Technical", to: "/technical" }

/** What the client of Sample Harbor asks for, and what we offer. */
const PRODUCTS = [
  ["Full body harness", "Harness with five rings, polyester", "Five rings, polyester", 12, "pc"],
  ["Rescue rope 50 m", "Rope of 50 meters, 11 mm thick", "50 meters, 11 mm", 6, "roll"],
  ["Safety helmet", "Helmet with a chin strap", "Helmet, chin strap", 12, "pc"],
  ["Rope bag", "Bag for 50 meters of rope", "Bag for 60 meters", 6, "pc"],
]
/** The evaluation of Sample Harbor with Leo as the Technical in-charge, and Cara to approve it. No product is judged yet. */
const toJudge = async ({ products = 2, approvers = ["cara"] } = {}) => {
  const deal = await sheet({ specs: false })
  await db(async (client) => {
    const id = await people(client)
    const run = (sql, ...values) => client.query(sql, values)
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    await run("delete from approval_answers")
    await run("delete from approvals")
    await run("delete from notifications")
    await run("delete from costing_signer_lists where list_key = 'evaluation'")
    for (const who of approvers) await run("insert into costing_signer_lists (list_key, employee_id) values ('evaluation', $1)", id[who])
    for (const [i, [name, asks, offer, quantity, unit]] of PRODUCTS.slice(0, products).entries()) {
      let line = (await run("select id from costing_tender_lines where matrix_id = $1 and position = $2", deal.matrix, i + 1)).rows[0]
      line ??= (await run("insert into costing_tender_lines (matrix_id, position, tender_specification, unit, quantity, created_by) values ($1, $2, $3, $4, $5, $6) returning id", deal.matrix, i + 1, asks, unit, quantity, id.ana)).rows[0]
      if (!(await run("select id from costing_components where tender_line_id = $1", line.id)).rows[0])
        await run("insert into costing_components (tender_line_id, position, name, quantity, unit, brand) values ($1, 1, $2, $3, $4, 'Sample')", line.id, name, quantity, unit)
      await run("update costing_tender_lines set tender_specification = $2 where id = $1", line.id, asks)
      await run("update costing_components set offer_specification = $2, compliance = null, compliance_note = null, complied_by = null where tender_line_id = $1", line.id, offer)
    }
    await run("update costing_matrices set compliance = null, compliance_note = null, compliance_by = null, compliance_at = null, compliance_officer_id = null where id = $1", deal.matrix)
    await client.query("commit")
  })
  return deal
}
/** Leo's verdict on one product, as he gives it himself. */
const judge = async (matrix, name, verdict, note = null) => {
  const id = await db(async (client) => (await client.query("select c.id from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1 and c.name = $2", [matrix, name])).rows[0].id)
  await as("leo", "PATCH", `costing_components?id=eq.${id}`, { compliance: verdict, compliance_note: note })
}
const remarks = (matrix, note) => as("leo", "PATCH", `costing_matrices?id=eq.${matrix}`, { compliance_note: note })
/** What was done so far was done yesterday afternoon, not in the middle of the night. */
const yesterday = async () => {
  await put("costing_signoffs set signed_at = $1", [at(-1, 15)])
  await put("costing_matrices set compliance_at = $1 where compliance_at is not null", [at(-1, 14)])
  await put("approvals set opened_at = $1", [at(-1, 14)])
}

/** The Technical list, once its rows are in. */
const list = async (open, who) => {
  const page = await open(who, "/technical", "Rescue kit for the pier")
  await page.waitForTimeout(1300)
  return page
}
/** The Technical sheet of one deal, with names for the finger and the ring. */
const sheetOf = async (open, who, id) => {
  const page = await open(who, `/technical/${id}`, /^1\.1/)
  await page.waitForTimeout(1800)
  await page.getByTestId("evaluation-bar").evaluate((el) => el.classList.add("the-bar"))
  await page.getByTestId("technical-verdict").evaluate((el) => el.classList.add("the-verdict"))
  return page
}
const product = (page, number) => page.getByTestId("technical-component").filter({ hasText: `${number} · ` })
/** Opens a product, and names its verdict and its remark. */
const openProduct = async (page, number) => {
  const row = product(page, number)
  await row.locator("button").first().click()
  await page.waitForTimeout(700)
  await mark(row.getByTestId("item-verdict").getByRole("combobox"), "verdict")
  await mark(row.locator("textarea").first(), "remark")
  return row
}
const choose = async (page, row, verdict) => {
  await row.getByTestId("item-verdict").getByRole("combobox").click()
  await page.waitForTimeout(500)
  await page.getByRole("option", { name: verdict, exact: true }).click()
  await page.waitForTimeout(1500)
}
const place = async (page, target, at) => {
  await scrollTo(target, at)
  await page.waitForTimeout(400)
}
/** "S0" said with a zero, as people say it; the caption keeps it as written. */
const spoken = (tutorials) =>
  Object.fromEntries(Object.entries(tutorials).map(([key, { lines, ...rest }]) => [key, { ...rest, lines: lines.map((line) => (/\bS0\b/.test(line.text) ? { ...line, say: line.text.replace(/\bS0\b/g, "S zero") } : line)) }]))

export { toJudge, judge, remarks, yesterday, list, sheetOf, openProduct, choose, place, product }

export default {
  seed,
  tutorials: spoken({}),
}
