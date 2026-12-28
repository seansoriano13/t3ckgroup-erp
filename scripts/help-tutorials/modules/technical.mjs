import { cost } from "../business.mjs"
import { inWindow, menu, scrollTo } from "../screen.mjs"
import { as, at, db, people, put, rpc, seed } from "../seed.mjs"
import { mark, sheet } from "./evaluation.mjs"

const action = { label: "Open Technical", to: "/technical" }

const BIGGER = "Bigger than the client asked for."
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
/** Another deal, Sample Clinic, that Leo has judged already. */
const another = async () => {
  const matrix = await cost("Sample Clinic")
  await db(async (client) => {
    const { leo } = await people(client)
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    await client.query("update costing_components set compliance = 'complies', complied_by = $2 where tender_line_id in (select id from costing_tender_lines where matrix_id = $1)", [matrix, leo])
    await client.query("update costing_matrices set technical_incharge_id = $2, compliance = 'complies', compliance_by = $2 where id = $1", [matrix, leo])
    await client.query("commit")
  })
}
/**
 * Leo's verdict on all four products. The rope bag we offer is too big: it deviates with `deviates`, he misses it with
 * `missed`, and otherwise the right bag is offered.
 */
const judged = async (matrix, { deviates = false, missed = false } = {}) => {
  if (!deviates && !missed) await put("costing_components set offer_specification = 'Bag for 50 meters' where name = 'Rope bag'")
  for (const [name] of PRODUCTS.slice(0, 3)) await judge(matrix, name, "complies")
  await judge(matrix, "Rope bag", deviates ? "deviates" : "complies", deviates ? BIGGER : null)
}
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
/**
 * A piece of the Technical sheet as it stands on a PC, as a picture the size of the phone. `marks` are places on it,
 * `{ bar: locator }`, for `css:.bar`.
 */
const onPc = async (page, clip, marks) => {
  const zoom = 390 / clip.width
  const picture = (await page.screenshot({ type: "jpeg", quality: 92, clip })).toString("base64")
  const places = []
  for (const [name, target] of Object.entries(marks)) {
    const box = await target.boundingBox()
    places.push([name, { ...box, width: Math.min(box.width, clip.x + clip.width - box.x - 12) }])
  }
  const shown = await page.context().newPage()
  await shown.setViewportSize({ width: 390, height: 844 })
  await shown.setContent(
    `<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#fff"><div id="paper" style="width:390px;height:${clip.height * zoom}px"></div>${places
      .map(([name, { x, y, width, height }]) => `<i class="${name}" style="position:absolute;left:${(x - clip.x) * zoom}px;top:${(y - clip.y) * zoom}px;width:${width * zoom}px;height:${height * zoom}px"></i>`)
      .join("")}</body>`,
  )
  await shown.evaluate((data) => (document.querySelector("#paper").attachShadow({ mode: "open" }).innerHTML = `<img src="data:image/jpeg;base64,${data}" style="width:390px;display:block">`), picture)
  await shown.waitForTimeout(400)
  return shown
}
/** "S0" said with a zero, as people say it; the caption keeps it as written. */
const spoken = (tutorials) =>
  Object.fromEntries(Object.entries(tutorials).map(([key, { lines, ...rest }]) => [key, { ...rest, lines: lines.map((line) => (/\bS0\b/.test(line.text) ? { ...line, say: line.text.replace(/\bS0\b/g, "S zero") } : line)) }]))


export default {
  seed,
  tutorials: spoken({
    "help-technical-list": {
      number: "15.1",
      title: "Which products wait for my verdict?",
      level: "basic",
      action,
      steps: [
        "Open the menu and press Technical, under Sales. You see it when you're the Technical in-charge of a deal.",
        "To check holds every deal that still has a product without your verdict.",
        "Progress shows how many of its products you have judged.",
        "Press a deal to open it. Each product that waits says Not judged.",
        "When every product has a verdict, the deal moves to Done.",
      ],
      lines: [
        { text: "You're the Technical in-charge of a deal. So you say if each product is what the client asked for.", do: [{ show: "list" }, { person: "Leo, technical", on: "Technical" }] },
        { text: "Open the menu, and tap Technical.", do: [{ show: "menu", how: "side", on: "menu" }, { tap: "Technical", then: "list", on: "tap" }] },
        { text: "Under To check are the deals that wait for you.", do: [{ ring: "css:.to-check", on: "check", pad: 4 }] },
        { text: "Here you see how many products you've judged. None of these four yet.", do: [{ ring: "css:.progress", on: "many", pad: 8 }] },
        { text: "Tap the deal. Every product that says Not judged needs your verdict.", do: [{ tap: "Rescue kit for the pier", then: "open", how: "up", on: "Tap" }, { ring: "first:Not judged", on: "Not", pad: 6 }] },
        { text: "When you've judged them all, the deal moves to Done.", pause: 1, do: [{ show: "done", how: "side", on: "deal" }, { ring: "css:.done", on: "Done", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { harbor, matrix } = await toJudge({ products: 4 })
        await another()
        const page = await list(open, "leo")
        await mark(page.getByRole("tab", { name: /To check/ }).or(page.getByRole("button", { name: /To check/ })).first(), "to-check")
        await mark(page.getByTestId("technical-progress").first().locator(".."), "progress")
        await shot(page, "list")
        const side = await list(open, "leo")
        await menu(side).click()
        await side.waitForTimeout(800)
        await scrollTo(side.getByText("Technical", { exact: true }).last(), 0.4)
        await side.waitForTimeout(300)
        await shot(side, "menu")
        await shot(await sheetOf(open, "leo", harbor), "open")
        await judged(matrix)
        const later = await open("leo", "/technical", /^Done/)
        await later.waitForTimeout(1200)
        const done = later.getByRole("tab", { name: /^Done/ }).or(later.getByRole("button", { name: /^Done/ })).first()
        await done.click()
        await later.waitForTimeout(700)
        await mark(done, "done")
        await shot(later, "done")
      },
    },
    "help-technical-verdict": {
      number: "15.2",
      title: "How do I say if a product complies or deviates?",
      level: "basic",
      action,
      steps: [
        "In Technical, press the deal, then press the product.",
        "Compare Asks for, which is what the client wants, with We offer.",
        "Press Not judged and choose Complies if it's what the client asked for. It saves right away.",
        "Choose Deviates if it's different. Type why in the remark, then press anywhere outside the box. The verdict and the remark are saved together.",
        "With Complies, the remark is optional.",
        "Only the Technical in-charge of the deal can give a verdict.",
      ],
      lines: [
        { text: "Is this product what the client asked for? Compare the two lines, what they ask for, and what we offer.", do: [{ show: "closed", look: "css:.first" }, { person: "Leo, technical", on: "product" }, { ring: "css:.first", on: "Compare", pad: 0 }] },
        { text: "Tap the product, and pick your verdict.", do: [{ tap: "css:.first", then: "opened", on: "Tap" }, { tap: "css:.verdict", then: "choices", on: "pick" }] },
        { text: "If it's the same, choose Complies. It's saved right away.", do: [{ tap: "Complies", then: "complies", on: "Complies" }, { ring: "css:.verdict", on: "saved", pad: 5 }] },
        { text: "This one is different, so choose Deviates.", do: [{ show: "bag", how: "side", on: "This", look: "css:.verdict" }, { ring: "css:.fourth", on: "different", pad: 0 }, { show: "why", on: "Deviates", look: "css:.verdict" }, { ring: "css:.verdict", pad: 5 }] },
        { text: "It needs a remark. Type why, and tap outside the box. Now it's saved.", pause: 1, do: [{ ring: "css:.remark", on: "remark", pad: 5 }, { show: "deviates", on: "Type", look: "css:.remark" }, { ring: ["css:.verdict", "css:.remark"], on: "saved", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await toJudge({ products: 4 })
        const page = await sheetOf(open, "leo", harbor)
        const first = product(page, "1.1")
        await mark(first.locator("button").first(), "first")
        await place(page, first, 0.12)
        await shot(page, "closed")
        await openProduct(page, "1.1")
        await place(page, first, 0.12)
        await shot(page, "opened")
        await first.getByRole("combobox").click()
        await page.waitForTimeout(700)
        await shot(page, "choices")
        await page.getByRole("option", { name: "Complies", exact: true }).click()
        await page.waitForTimeout(1600)
        await shot(page, "complies")
        const other = await sheetOf(open, "leo", harbor)
        const bag = await openProduct(other, "4.1")
        await mark(bag.locator("button").first(), "fourth")
        await place(other, bag, 0.12)
        await shot(other, "bag")
        await choose(other, bag, "Deviates")
        await place(other, bag, 0.12)
        await shot(other, "why")
        await bag.locator("textarea").first().fill(BIGGER)
        await bag.locator("textarea").first().blur()
        await other.waitForTimeout(1800)
        await shot(other, "deviates")
      },
    },
    "help-technical-many": {
      number: "15.3",
      title: "Can I give one verdict to many products?",
      level: "everyday",
      action,
      steps: [
        "Yes, on a PC or a tablet. On a phone, you give the verdicts one by one.",
        "In Technical, press the deal. Tick the box of each product, or the box at the top for all of them.",
        "Beside Set verdict, press Complies, Deviates or Not judged.",
        "For Deviates, type one remark and press Set Deviates. Every ticked product gets that remark.",
        "If some already have a verdict, the ERP asks first. Press Only the unjudged to leave those as they are, or All checked to change them too.",
      ],
      lines: [
        { text: "Do many products get the same verdict? On a PC, you can do them all at once.", do: [{ show: "table" }, { person: "Leo, technical", on: "PC" }] },
        { text: "Open the deal, and tick the box of each product.", do: [{ ring: "css:.boxes", on: "box", pad: 5 }, { show: "ticked", on: "each" }] },
        { text: "Then choose the verdict at the top. Here, all three comply.", do: [{ ring: "css:.bulk", on: "top", pad: 4 }, { tap: "css:.complies", then: "saved", how: "side", on: "comply" }] },
        { text: "Now all three say Complies.", do: [{ ring: "css:.three", on: "three", pad: 4 }] },
        { text: "If you choose Deviates, you type one remark, and every ticked product gets it.", do: [{ show: "remark", how: "side", on: "Deviates" }, { ring: "css:.ask", on: "remark", pad: 5 }] },
        { text: "On a phone, there are no boxes. There you judge them one by one.", pause: 1, do: [{ show: "phone", how: "side", on: "phone" }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await toJudge({ products: 4 })
        const phone = await sheetOf(open, "leo", harbor)
        await place(phone, product(phone, "1.1"), 0.12)
        await shot(phone, "phone")
        const page = await sheetOf(open, "leo", harbor)
        await page.setViewportSize({ width: 820, height: 1500 })
        await page.reload()
        await page.getByText(/^1\.1/).first().waitFor()
        await page.waitForTimeout(2000)
        const top = (await page.getByTestId("evaluation-bar").boundingBox()).y - 14
        const clip = { x: 28, y: top, width: 522, height: 1120 }
        const boxes = page.getByTestId("technical-component").getByRole("checkbox")
        /** The place that these things take up together. */
        const around = (...targets) => ({
          boundingBox: async () => {
            const all = await Promise.all(targets.map((target) => target.boundingBox()))
            const [x, y] = [Math.min(...all.map((b) => b.x)), Math.min(...all.map((b) => b.y))]
            return { x, y, width: Math.max(...all.map((b) => b.x + b.width)) - x, height: Math.max(...all.map((b) => b.y + b.height)) - y }
          },
        })
        const verdicts = page.getByTestId("technical-component").getByRole("combobox")
        const bar = page.getByTestId("bulk-verdict-bar")
        const tick = async () => {
          for (const i of [0, 1, 2]) await boxes.nth(i).click()
          await page.waitForTimeout(600)
        }
        await shot(await onPc(page, clip, { boxes: around(boxes.nth(0), boxes.nth(2)) }), "table")
        await tick()
        await shot(await onPc(page, clip, { bulk: around(bar.getByText("3 products checked"), bar.getByRole("button", { name: "Not judged" })), complies: bar.getByRole("button", { name: "Complies" }), boxes: around(boxes.nth(0), boxes.nth(2)) }), "ticked")
        await bar.getByRole("button", { name: "Deviates" }).click()
        await bar.getByRole("textbox").fill("Not the color the client asked for.")
        await page.waitForTimeout(600)
        await shot(await onPc(page, clip, { ask: bar.getByRole("textbox") }), "remark")
        await page.reload()
        await page.getByText(/^1\.1/).first().waitFor()
        await page.waitForTimeout(2000)
        await tick()
        await bar.getByRole("button", { name: "Complies" }).click()
        await bar.waitFor({ state: "hidden" })
        await page.waitForTimeout(1500)
        await shot(await onPc(page, { ...clip, x: 240, width: 400, height: 860 }, { three: around(verdicts.nth(0), verdicts.nth(2)) }), "saved")
      },
    },
    "help-technical-approve": {
      number: "15.4",
      title: "Approvers: how do I approve the evaluation?",
      level: "everyday",
      action,
      steps: [
        "In Technical, open Waiting for approval, and press the deal. You see it if you're on the Evaluation of Specification list.",
        "Read what the client asks for, what we offer, and the verdict on each product.",
        "Go down to Technical verdict for the result and the remarks.",
        "At the top, press Approve the evaluation. One approval covers every product.",
        "There is no Decline here. If you don't agree, talk to the Technical in-charge, who can change the verdict.",
        "It also waits in All Approvals.",
      ],
      lines: [
        { text: "Technical has judged every product of this deal. Now it needs your approval.", do: [{ show: "list" }, { person: "Cara, approver", on: "your" }] },
        { text: "Open Technical. Under Waiting for approval, tap the deal.", do: [{ ring: "css:.to-approve", on: "Waiting", pad: 4 }, { tap: "Rescue kit for the pier", then: "open", how: "up", on: "tap" }] },
        { text: "Read what they ask for, what we offer, and the verdict on each one.", do: [{ ring: "css:.the-products", on: "ask", pad: 4 }] },
        { text: "Below, you see the result for the whole deal, and the remarks.", do: [{ show: "below", on: "Below", look: "css:.the-verdict" }, { ring: "css:.the-verdict", on: "result", pad: 4 }] },
        { text: "Do you agree? Go back up, and tap Approve the evaluation.", do: [{ show: "open", on: "up" }, { tap: "Approve the evaluation", then: "approved", on: "Approve", look: "css:.the-bar" }] },
        { text: "That's one approval for all the products, with your name on it.", pause: 1, do: [{ ring: "css:.the-bar", on: "one", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { harbor, matrix } = await toJudge({ products: 4 })
        await judged(matrix)
        await remarks(matrix, "All four are the same as what the client asked for.")
        await yesterday()
        const page = await list(open, "cara")
        await mark(page.getByRole("tab", { name: /^Waiting for approval/ }).or(page.getByRole("button", { name: /^Waiting for approval/ })).first(), "to-approve")
        await shot(page, "list")
        const cara = await sheetOf(open, "cara", harbor)
        await mark(product(cara, "1.1").locator("xpath=.."), "the-products")
        await shot(cara, "open")
        await place(cara, cara.getByTestId("technical-verdict"), 0.3)
        await shot(cara, "below")
        await cara.getByRole("button", { name: "Approve the evaluation" }).click()
        await cara.getByText("Evaluation approved").first().waitFor()
        await cara.waitForTimeout(1500)
        await place(cara, cara.getByTestId("evaluation-bar"), 0.15)
        await shot(cara, "approved")
      },
    },
    "help-technical-one-deviates": {
      number: "15.5",
      title: "One product deviates. What happens to the whole verdict?",
      level: "tricky",
      action,
      steps: [
        "One product that deviates is enough. The whole Technical verdict is then Deviates.",
        "You can't choose the whole verdict yourself. It follows from the products, once each one has a verdict.",
        "In the box under Technical verdict, type which product deviates and why. The evaluation can't be approved without it.",
        "The deal isn't lost because of it. The approver reads your remarks, and can still approve the evaluation.",
        "If Sales or Purchasing changes the offer, open the product and change its verdict. The whole verdict changes with it.",
      ],
      lines: [
        { text: "Three products comply, but one deviates.", do: [{ show: "products" }, { person: "Leo, technical", on: "products" }, { ring: "css:.fourth", on: "one", pad: 0 }] },
        { text: "So the whole verdict is Deviates. One product is enough.", do: [{ show: "verdict", on: "whole", look: "css:.the-verdict" }, { ring: "Deviates", on: "Deviates", pad: 6 }] },
        { text: "You don't pick this yourself. It follows from the products.", do: [{ ring: "Follows from the products*", on: "follows", pad: 6 }] },
        { text: "Now write which product deviates, and why. Without that, nobody can approve the evaluation.", do: [{ ring: "css:.the-remarks", on: "write", pad: 5 }, { show: "written", on: "why", look: "css:.the-remarks" }, { ring: "css:.the-remarks", on: "Without", pad: 5 }] },
        { text: "The deal isn't lost. The approver reads your remarks, and can still approve it.", pause: 1, do: [{ show: "cara", how: "side", on: "approver" }, { person: "Cara, approver", on: "approver" }, { ring: "css:.the-verdict", on: "remarks", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { harbor, matrix } = await toJudge({ products: 4 })
        await judged(matrix, { deviates: true })
        const page = await sheetOf(open, "leo", harbor)
        await mark(product(page, "4.1").locator("button").first(), "fourth")
        await place(page, product(page, "1.1"), 0.06)
        await shot(page, "products")
        const box = page.getByTestId("technical-verdict").locator("textarea")
        await mark(box, "the-remarks")
        await place(page, page.getByTestId("technical-verdict"), 0.35)
        await shot(page, "verdict")
        await box.fill("The rope bag is bigger than the client asked for. The rest complies.")
        await box.blur()
        await page.waitForTimeout(1800)
        await shot(page, "written")
        await yesterday()
        const cara = await sheetOf(open, "cara", harbor)
        await place(cara, cara.getByTestId("technical-verdict"), 0.35)
        await shot(cara, "cara")
      },
    },
    "help-technical-own-verdict": {
      number: "15.6",
      title: "I gave the verdict. Why can't I approve the evaluation?",
      level: "tricky",
      action,
      steps: [
        "The Technical in-charge gives the verdict, so someone else approves it, even if you're on the approvers' list too.",
        "Another person on the Evaluation of Specification list opens the deal in Technical and presses Approve the evaluation.",
        "You can still approve the deals where someone else is the Technical in-charge.",
        "If nobody else is on the list, ask a Super Admin to add someone in Settings, under Approvers.",
      ],
      lines: [
        { text: "You're on the list of approvers. But for this deal, you don't get the button to approve.", do: [{ show: "leo" }, { person: "Leo, technical", on: "approvers" }, { ring: "css:.the-bar", on: "button", pad: 4 }] },
        { text: "That's because you're its Technical in-charge. You gave the verdict yourself.", do: [{ ring: "You are the Technical in-charge*", on: "Technical", pad: 6 }] },
        { text: "Nobody approves their own verdict, so someone else on the list does it.", do: [{ show: "cara", how: "side", on: "someone" }, { person: "Cara, approver", on: "someone" }, { ring: "Approve the evaluation", on: "list", pad: 6 }] },
        { text: "Is nobody else on the list? Ask a Super Admin to add someone.", pause: 1, do: [{ rows: [["The verdict", "From the Technical in-charge"], ["The approval", "From someone else on the list"], ["Nobody else on it?", "Ask a Super Admin to add someone"]], says: ["nobody", "list", "Ask"] }] },
      ],
      async record({ open, shot }) {
        const { harbor, matrix } = await toJudge({ products: 4, approvers: ["cara", "leo"] })
        await judged(matrix)
        await yesterday()
        await shot(await sheetOf(open, "leo", harbor), "leo")
        await shot(await sheetOf(open, "cara", harbor), "cara")
      },
    },
    "help-technical-approve-again": {
      number: "15.7",
      title: "I approved the evaluation. Why does it wait for me again?",
      level: "tricky",
      action,
      steps: [
        "Something changed after you approved, so your approval was cleared.",
        "Open the deal in Technical. Beside Not approved, you can read what changed.",
        "These changes clear it: a verdict, a remark, what the client asks for, what we offer, and a product added or removed.",
        "Read the products again, and press Approve the evaluation if you still agree.",
        "The bid can't be decided as a Go until it's approved again.",
      ],
      lines: [
        { text: "You approved this evaluation, and now it waits for you again.", do: [{ show: "before", look: "css:.the-bar" }, { person: "Cara, approver", on: "You" }, { ring: "css:.the-bar", on: "approved", pad: 4 }, { show: "list", how: "side", on: "waits" }] },
        { text: "Open the deal, and it tells you why. A verdict was changed after you approved.", do: [{ tap: "Rescue kit for the pier", then: "open", how: "up", on: "Open" }, { ring: "The last approval was cleared*", on: "why", pad: 6 }] },
        { text: "Your approval was for the old verdict, so the ERP cleared it.", do: [{ ring: "css:.fourth", on: "verdict", pad: 0 }] },
        { text: "It's the same when the offer changes, or what the client asks for.", do: [{ show: "open", on: "offer", look: "css:.the-products" }, { ring: "css:.the-products", on: "client", pad: 4 }] },
        { text: "Read it once more. If you still agree, tap Approve the evaluation.", pause: 1, do: [{ show: "open", on: "Read" }, { tap: "Approve the evaluation", then: "again", on: "Approve", look: "css:.the-bar" }] },
      ],
      async record({ open, shot }) {
        const { harbor, matrix } = await toJudge({ products: 4 })
        await judged(matrix, { missed: true })
        await rpc("cara", "costing_sign", { p_matrix_id: matrix, p_role: "evaluation_approved" })
        await yesterday()
        await shot(await sheetOf(open, "cara", harbor), "before")
        await judge(matrix, "Rope bag", "deviates", BIGGER)
        await remarks(matrix, "The rope bag is bigger than the client asked for.")
        await shot(await list(open, "cara"), "list")
        const page = await sheetOf(open, "cara", harbor)
        await mark(product(page, "1.1").locator("xpath=.."), "the-products")
        await mark(product(page, "4.1").locator("button").first(), "fourth")
        await shot(page, "open")
        await page.getByRole("button", { name: "Approve the evaluation" }).click()
        await page.getByText("Evaluation approved").first().waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "again")
      },
    },
  }),
}
