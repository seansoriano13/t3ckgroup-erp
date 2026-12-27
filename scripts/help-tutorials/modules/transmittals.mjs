import { buying } from "../business.mjs"
import { db, pdf, people, put, rpc, seed } from "../seed.mjs"
import { inWindow, paper, picture, scrollTo, withNotice } from "../screen.mjs"

const LIST = "/purchasing/transmittals"
const action = { label: "Open Transmittals", to: LIST }
const HARNESS = { line: 9100, name: "Full body harness", quantity: 30 }
const ANCHOR = { line: 9101, name: "Anchor point", quantity: 40 }
const FIRST = 241
export const IPAS = "TGIPAS_118"
let P

/** No slip on the page, the next one gets the same number every time, and two people on each list. */
export const clean = () =>
  db(async (c) => {
    await c.query(`begin; set local session_replication_role = replica;
      ${["transmittal_lines", "transmittal_ipas", "transmittal_sors", "transmittal_messages", "transmittal_stages", "transmittal_packing_files", "transmittal_products", "transmittal_references", "transmittal_pending_notices", "transmittal_cleared_signatures", "transmittals"].map((t) => `delete from ${t};`).join(" ")}
      delete from pms_evidence where record_type = 'transmittal_stage';
      delete from approval_answers where approval_id in (select id from approvals where type_key ~ 'transmittal'); delete from approvals where type_key ~ 'transmittal';
      delete from notifications; commit`)
    await c.query("select setval('transmittal_number_seq', $1)", [FIRST - 1])
    await c.query("delete from ipas_signer_lists where list_key in ('transmittal_warehouse','transmittal_technical','transmittal_check_by')")
    for (const [list, who] of [["warehouse", "ben"], ["warehouse", "gina"], ["technical", "leo"], ["technical", "finn"], ["check_by", "cara"], ["check_by", "ivy"]])
      await c.query("insert into ipas_signer_lists (list_key, employee_id) values ($1, $2)", [`transmittal_${list}`, P[who]])
  })

const one = (sql, args) => db(async (c) => (await c.query(sql, args)).rows[0])
const STEPS = ["draft", "submitted", "rated", "checked", "released", "inspected", "odoo", "first", "closed"]
/** A slip that Dan made, moved on by the right people up to one step. */
export async function slip({ upTo = "submitted", technical = true, lines = [HARNESS, ANCHOR], na = {}, keep = false } = {}) {
  if (!keep) await clean()
  const { id: ipas } = await one("select id from ipas where number = $1", [IPAS])
  const { id: sor } = await one("select id from sales_opportunities where sales_reference = 'S90103'")
  const { id } = await rpc("dan", "transmittal_create", {
    p_fields: { origin: "purchasing", check_warehouse: true, check_technical: technical, priority: "high", entity: "T3CK GROUP" },
    p_product_ids: [],
    p_reference_ids: [],
    p_lines: lines.map((l) => ({ kind: "po_line", ipas_id: ipas, odoo_po_line_id: l.line, description: l.name, unit: "pc", quantity: l.quantity, opportunity_id: sor, over_claim_remark: l.remark ?? null })),
  })
  const reached = (step) => STEPS.indexOf(upTo) >= STEPS.indexOf(step)
  const rate = async (who) => {
    const rows = await db(async (c) => (await c.query("select id, description from transmittal_lines where transmittal_id = $1", [id])).rows)
    await rpc(who, "transmittal_rate", { p_transmittal_id: id, p_line_ratings: rows.map((r) => ({ line_id: r.id, rating: na[r.description] ? "na" : "gc", remark: na[r.description] ?? "", in_charge_id: P[who] })) })
  }
  const sign = async (who, stage, other) => {
    await rpc(who, "transmittal_complete_stage", { p_transmittal_id: id, p_stage: stage, p_other_signer_id: P[other], p_other_signer_name: null, p_remarks: null, p_no_pictures_reason: "Boxes still sealed", p_sign_as_second: false })
    const row = await one("select id from transmittal_stages where transmittal_id = $1 and stage = $2", [id, stage])
    await rpc(other, "transmittal_confirm_signature", { p_stage_id: row.id, p_confirm: true })
  }
  if (reached("submitted")) await rpc("dan", "transmittal_submit", { p_transmittal_id: id })
  if (reached("rated")) await rate("ben")
  if (reached("checked")) await sign("ben", "warehouse_checking", "gina")
  if (technical && reached("released")) await sign("ben", "warehouse_releasing", "leo")
  if (technical && reached("inspected")) {
    await rate("leo")
    await sign("leo", "technical_inspection", "finn")
  }
  if (reached("odoo")) await rpc("ben", "transmittal_received_in_odoo", { p_transmittal_id: id, p_ref: "WH/IN/00241" })
  if (reached("first")) await rpc("cara", "transmittal_check", { p_transmittal_id: id, p_slot: 1 })
  if (reached("closed")) await rpc("ivy", "transmittal_check", { p_transmittal_id: id, p_slot: 2 })
  await db((c) => c.query("delete from notifications"))
  return id
}

/** The films are made at any hour: a time outside the working day reads as ten in the morning. No amount is shown, even a made-up one. */
export const daytime = (page) =>
  page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const next = node.nodeValue.replace(/\b(\d{1,2}):(\d\d)(:\d\d)? ?(AM|PM)/g, (all, h, m, s, half) => {
        const hour = (Number(h) % 12) + (half === "PM" ? 12 : 0)
        return hour >= 8 && hour < 18 ? all : `${h.length > 1 ? "10" : 10}:${m}${s ?? ""} AM`
      }).replace(/([€₱$]|PHP|USD)\s?\d[\d,]*(?:\.\d+)?/g, (amount) => amount.replace(/\d/g, "•"))
      if (next !== node.nodeValue) node.nodeValue = next
    }
  })

export async function start() {
  await seed()
  await buying()
  P = await db(people)
  await db(async (c) => {
    await c.query("begin; set local session_replication_role = replica")
    await c.query("update ipas set number = $1 where po_number = 'P90501'", [IPAS])
    await c.query("update ipas set number = 'TGIPAS_119' where po_number = 'P90502'")
    await c.query("commit")
  })
}
/** Letters are said one by one. */
const spoken = (text) => text.replace(/\b(GC|NA)\b\.?/g, (w) => `${w[0]}.${w[1]}.`).replace(/\bP0\b/g, "P.O.").replace(/\bTG03\b/g, "T.G. zero three")
const line = (text, moves, more = {}) => ({ text, ...(spoken(text) === text ? {} : { say: spoken(text) }), ...more, do: moves })
/** Every still is taken by daylight. */
const film = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([id, t]) => [
      id,
      {
        action,
        ...t,
        record: ({ shot, ...ctx }) =>
          t.record({
            ...ctx,
            shot: async (page, name) => {
              await daytime(page)
              // The recording loses the height limit of the sheet at the bottom, so the sheet carries its own
              await page.locator("[data-slot=drawer-content]").evaluateAll((all) => all.forEach((el) => (el.style.maxHeight = "760px")))
              await shot(page, name)
            },
          }),
      },
    ]),
  )

/** A name of our own for something a recording points at. */
const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
const bar = (page) => page.getByRole("button", { name: /^(Your|Next) move/ }).first()
/** One slip, open on a person's phone. */
const openSlip = async (open, who, id) => {
  const page = await open(who, `${LIST}/${id}`, `TG03-${FIRST}`)
  await bar(page).waitFor()
  await page.waitForTimeout(900)
  await mark(bar(page), "movebar")
  return page
}
const markLines = (page) => mark(page.locator("[role=dialog] section").filter({ hasText: /Lines · \d/ }).last(), "lines")
/** Opens the "Your move" sheet of a slip. */
const openMoves = async (page) => {
  await bar(page).click()
  await page.getByText("Your move", { exact: true }).last().waitFor()
  await page.waitForTimeout(900)
}
/** Brings one step of the sheet up. */
const step = async (page, name, place = 0.12) => {
  const row = inWindow(page).getByRole("button", { name }).last()
  await scrollTo(row, place)
  await page.waitForTimeout(250)
  return row
}
/** Fills the sign form of a stage in the open sheet, takes its pictures ("moves", "ready") and signs. */
const signForm = async (page, { file, other, button, shot }) => {
  const sheet = inWindow(page)
  const chooser = page.waitForEvent("filechooser")
  await sheet.getByText("Add pictures or videos").first().click()
  await (await chooser).setFiles([await picture(page, "roof", file)])
  await sheet.getByText(file).waitFor()
  await page.waitForTimeout(1500)
  const pics = sheet.getByText(file).first().locator("xpath=ancestor::ul[1]/..")
  await scrollTo(pics, 0.45)
  await mark(pics, "pics")
  await shot(page, "moves")
  await sheet.getByText("Pick a name").first().click()
  await page.waitForTimeout(500)
  await page.getByText(other, { exact: true }).last().click()
  await page.waitForTimeout(700)
  const sign = sheet.getByRole("button", { name: button })
  await scrollTo(sign, 0.7)
  await page.waitForTimeout(300)
  await mark(sign, "sign")
  await mark(sheet.getByText(other, { exact: true }).last().locator("xpath=ancestor::button[1]"), "who")
  await shot(page, "ready")
  await sign.click()
}
const newSlip = async (open, who = "dan") => {
  const page = await open(who, LIST, "Raise Transmittal")
  await page.getByRole("button", { name: "Raise Transmittal" }).click()
  await page.getByPlaceholder("Fill from an IPAS number").waitFor()
  await page.waitForTimeout(1200)
  return page
}
const fill = async (page) => {
  await page.getByPlaceholder("Fill from an IPAS number").fill(IPAS)
  await page.getByRole("button", { name: "Fill lines" }).click()
  await page.getByText(/^On the slip · /).waitFor()
  await page.waitForTimeout(700)
  await page.evaluate(() => document.activeElement?.blur())
}
const pick = async (page, pill, choice) => {
  await page.getByRole("button", { name: pill }).last().click()
  await page.waitForTimeout(500)
  await page.getByText(choice, { exact: true }).last().click()
  await page.waitForTimeout(500)
}

export default {
  seed: start,
  tutorials: film({
    "help-transmittal-slip": {
      number: "22.1",
      title: "What is a Transmittal slip, and what checks does it go through?",
      level: "basic",
      steps: [
        "A Transmittal is a TG03 slip: the list of the goods that came in, line by line.",
        "Open one from the Transmittals page to see its lines, how many, and which order they're from.",
        "On a phone, press the Your move bar at the bottom to see its checks and who signed. On a computer, they're on the page.",
        "The usual checks: Warehouse checking, Warehouse releasing, Technical inspection, Received in Odoo, then two Check by signatures.",
        "A slip can also go to the Warehouse only, or to Technical only. The person who makes it picks this under Checking.",
        "After the second Check by, the slip is Closed.",
      ],
      lines: [
        line("When goods come in, they get a slip. It's called a Transmittal.", [{ show: "list", look: "css:.slip" }, { ring: "css:.slip", on: "slip", pad: 2 }]),
        line("Open it to see what came in, how many, and from which order.", [{ tap: "css:.slip", then: "slip", how: "side", on: "Open" }, { ring: "css:.lines", on: "what", pad: 4 }]),
        line("The bar at the bottom shows who must sign.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "Warehouse checking" }]),
        line("The Warehouse checks the goods, then releases them. Technical inspects them.", [{ ring: "css:.s0", on: "Warehouse", pad: 0 }, { ring: "css:.s1", on: "releases", pad: 0 }, { ring: "css:.s2", on: "Technical", pad: 0 }]),
        line("Then someone records that they were received in Odoo.", [{ ring: "css:.s3", on: "received", pad: 0 }]),
        line("Last, two different people sign Check by, and the slip closes.", [{ ring: "css:.s4", on: "two", pad: 0 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip({ upTo: "checked" })
        const list = await open("dan", LIST, `TG03-${FIRST}`)
        await mark(list.locator("tbody tr").first(), "slip")
        await shot(list, "list")
        const page = await openSlip(open, "dan", id)
        await markLines(page)
        await shot(page, "slip")
        await openMoves(page)
        const rows = inWindow(page).locator("ol > li > button")
        for (let i = 0; i < 5; i++) await mark(rows.nth(i), `s${i}`)
        await shot(page, "moves")
      },
    },
    "help-raise-transmittal": {
      number: "22.2",
      title: "How do I raise a slip from an IPAS?",
      level: "basic",
      steps: [
        "Purchasing, and the people on the Warehouse and Logistics lists, can raise a slip.",
        "On the Transmittals page, press Raise Transmittal and type the IPAS number.",
        "Or start in the IPAS: press Raise a Transmittal under Your move. The number is filled in for you.",
        "Press Fill lines. Every item of the order that's still to be delivered goes on the slip.",
        "Under On the slip, change a number if fewer came in, and press the bin to take off what didn't come.",
        "Pick the Priority, and check that Checking is right: Warehouse, TCA Technical, or both.",
        "Press Save draft to finish it later, or Submit to send it.",
      ],
      lines: [
        line("Did the goods of an order come in? Tap Raise Transmittal.", [{ show: "list" }, { tap: "Raise Transmittal", then: "form", how: "up", on: "Raise" }]),
        line("Type the IPAS number of the order, and tap Fill lines.", [{ show: "typed", on: "Type" }, { ring: "css:.ipasno", on: "number", pad: 4 }, { tap: "Fill lines", then: "filled", on: "Fill" }]),
        line("Its items are now on the slip.", [{ show: "lines", on: "items", look: "css:.onslip" }, { ring: "css:.onslip", on: "slip", pad: 4 }]),
        line("Check how many came in. You can change the number.", [{ ring: "css:.qty", on: "many", pad: 5 }, { show: "changed", on: "change" }]),
        line("Pick a priority.", [{ show: "pills", on: "Pick", look: "css:.prio" }, { ring: "css:.prio", on: "priority", pad: 4 }], { pause: 1 }),
        line("Checking says who must check the goods.", [{ ring: "css:.checking", on: "Checking", pad: 4 }]),
        line("Then tap Save draft, or Submit when it's ready.", [{ tap: "Save draft", then: "draft", how: "up", on: "Save", look: "Draft" }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        await clean()
        const page = await open("dan", LIST, "Raise Transmittal")
        await shot(page, "list")
        await page.getByRole("button", { name: "Raise Transmittal" }).click()
        const number = page.getByPlaceholder("Fill from an IPAS number")
        await number.waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "form")
        await number.fill(IPAS)
        await mark(number, "ipasno")
        await shot(page, "typed")
        await page.getByRole("button", { name: "Fill lines" }).click()
        await page.getByText(/^On the slip · /).waitFor()
        await page.waitForTimeout(800)
        await shot(page, "filled")
        await scrollTo(page.getByText(/^On the slip · /), 0.12)
        const items = page.locator("ul", { has: page.getByLabel("Quantity") }).last()
        await mark(items, "onslip")
        const quantity = page.getByLabel("Quantity").last()
        await mark(quantity, "qty")
        await page.waitForTimeout(300)
        await shot(page, "lines")
        await quantity.fill("25")
        await page.evaluate(() => document.activeElement?.blur())
        await page.waitForTimeout(300)
        await shot(page, "changed")
        await scrollTo(page.getByText("The slip", { exact: true }).last(), 0.15)
        await pick(page, /^Priority/, "High")
        await mark(page.getByRole("button", { name: /^Priority/ }).last(), "prio")
        await mark(page.getByRole("button", { name: /^Checking/ }).last(), "checking")
        await shot(page, "pills")
        await page.getByRole("button", { name: "Save draft" }).click()
        await page.getByText(`TG03-${FIRST}`).last().waitFor()
        await page.waitForTimeout(8500)
        await shot(page, "draft")
      },
    },
    "help-submit-transmittal": {
      number: "22.3",
      title: "How do I submit a slip, and who checks it first?",
      level: "basic",
      steps: [
        "Open your draft from the Transmittals page.",
        "Read its lines once more, then press the Your move bar and press Submit.",
        "The Warehouse checks it first. If Checking is only TCA Technical, Technical goes first.",
        "The people who check it get a notice, and the slip shows Waiting on Warehouse.",
        "Still raising the slip? Submit is at the bottom of the form, too. If it's grey, the words above it say what's missing.",
      ],
      lines: [
        line("Your slip is still a draft. Nobody checks it until you submit it.", [{ show: "draft" }, { ring: "Draft", on: "draft", pad: 6 }]),
        line("Are the lines right? Tap the bar at the bottom.", [{ ring: "css:.lines", on: "lines", pad: 4 }, { tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.submit" }]),
        line("Then tap Submit.", [{ tap: "css:.submit", then: "sent", how: "down", on: "Submit" }], { pause: 1 }),
        line("Now it's waiting on the Warehouse. They check it first.", [{ ring: "Waiting on Warehouse", on: "waiting", pad: 6 }]),
        line("If you picked only Technical, it goes straight to them.", [{ look: "css:.checking", on: "only" }, { ring: "css:.checking", on: "Technical", pad: 4 }]),
        line("They get a notice, so you don't need to message them.", [{ person: "Ben, Warehouse", on: "They" }, { show: "notice", how: "side", on: "They" }, { ring: "css:.note", on: "notice", pad: 2 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip({ upTo: "draft" })
        const page = await openSlip(open, "dan", id)
        await markLines(page)
        await shot(page, "draft")
        await openMoves(page)
        const submit = inWindow(page).getByRole("button", { name: "Submit" }).last()
        await mark(submit, "submit")
        await shot(page, "moves")
        await submit.click()
        await page.waitForTimeout(6500)
        await page.keyboard.press("Escape")
        await page.waitForTimeout(900)
        await mark(page.getByText("Checking", { exact: true }).last().locator("xpath=.."), "checking")
        await shot(page, "sent")
        const his = await open("ben", LIST, "Raise Transmittal")
        await his.locator("header").getByRole("button", { name: /notif/i }).first().click()
        await his.waitForTimeout(1500)
        await mark(his.getByText(new RegExp(`TG03-${FIRST}`)).last(), "note")
        await shot(his, "notice")
      },
    },
    "help-warehouse-check-slip": {
      number: "22.4",
      title: "How does the Warehouse check and rate a slip?",
      level: "everyday",
      steps: [
        "Open the slip that waits on the Warehouse. You must be on the Warehouse list to check it.",
        "Press a line to open it, then press GC (good condition) or NA (needs attention). NA asks you why.",
        "If the rest is good, press Mark unrated as GC. It rates every line that has no rating yet.",
        "Press the Your move bar. Add pictures or videos, or type why there are none.",
        "Pick who inspected with you, then press Sign Warehouse checking.",
        "That person gets a notice to confirm their name.",
        "Next is Warehouse releasing. If the slip has no Technical check, it goes to Check by.",
      ],
      lines: [
        line("The goods are here. Open the first line and rate it.", [{ show: "slip", look: "css:.lines" }, { tap: "Full body harness", then: "open", on: "Open", look: "css:.rate" }]),
        line("GC means good condition. NA means it needs attention, and asks you why.", [{ ring: "css:.gc", on: "GC", pad: 4 }, { ring: "css:.na", on: "NA", pad: 4 }]),
        line("Is the rest good, too? This button marks it all as GC.", [{ show: "one", on: "Is", look: "css:.all" }, { tap: "css:.all", then: "rated", on: "button", look: "css:.lines" }]),
        line("Now tap the bar at the bottom, and add your pictures.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar" }, { ring: "css:.pics", on: "pictures", pad: 5 }]),
        line("Pick who inspected with you, and tap Sign.", [{ show: "ready", on: "Pick", look: "css:.who" }, { ring: "css:.who", on: "who", pad: 5 }, { tap: "css:.sign", then: "signed", on: "Sign" }]),
        line("They confirm it, and the slip moves on to releasing.", [{ look: "css:.next", on: "confirm" }, { ring: "css:.next", on: "slip", pad: 0 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip()
        const page = await openSlip(open, "ben", id)
        await markLines(page)
        await shot(page, "slip")
        await page.getByText("Full body harness", { exact: true }).last().click()
        await page.waitForTimeout(700)
        const gc = page.getByRole("button", { name: "GC", exact: true }).first()
        await scrollTo(gc, 0.55)
        await mark(gc, "gc")
        await mark(page.getByRole("button", { name: "NA", exact: true }).first(), "na")
        await mark(gc.locator("xpath=../.."), "rate")
        await shot(page, "open")
        await gc.click()
        await page.waitForTimeout(1500)
        await page.getByText("Full body harness", { exact: true }).last().click()
        await page.waitForTimeout(700)
        await scrollTo(page.getByText(/^Lines · /).last(), 0.2)
        await mark(page.getByRole("button", { name: /unrated as GC/ }), "all")
        await shot(page, "one")
        await page.getByRole("button", { name: /unrated as GC/ }).click()
        await page.getByText("All rated").waitFor()
        await page.waitForTimeout(1200)
        await markLines(page)
        await mark(bar(page), "movebar")
        await shot(page, "rated")
        await openMoves(page)
        await signForm(page, { file: "boxes-on-arrival.jpg", other: "Gina Demo", button: "Sign Warehouse checking", shot })
        await page.waitForTimeout(3000)
        await mark(await step(page, /^Warehouse releasing/, 0.2), "next")
        await shot(page, "signed")
      },
    },
    "help-technical-inspect-slip": {
      number: "22.5",
      title: "How does Technical inspect and sign a slip?",
      level: "everyday",
      steps: [
        "You can start when the slip shows Waiting on Technical, after the Warehouse releases it. You must be on the Technical list.",
        "Rate each line GC or NA under TCA Technical. Yours stands beside the Warehouse's.",
        "Press the Your move bar. Add pictures or videos, or type why there are none.",
        "Pick who inspected with you, then press Sign Technical inspection.",
        "To print your report, press More, then Print TSR. Print with photographs adds your pictures.",
      ],
      lines: [
        line("The Warehouse released the goods. Now it's Technical's turn.", [{ show: "slip" }, { ring: "Waiting on Technical", on: "Technical's", pad: 6 }]),
        line("Rate each line, GC or NA. Yours stands beside the Warehouse's.", [{ tap: "Full body harness", then: "open", on: "Rate", look: "css:.both" }, { ring: "css:.mine", on: "Yours", pad: 5 }]),
        line("Then tap the bar at the bottom.", [{ show: "rated", on: "Then", look: "css:.lines" }, { tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.pics" }]),
        line("Add your pictures, and pick who inspected with you.", [{ ring: "css:.pics", on: "pictures", pad: 5 }, { show: "ready", on: "pick", look: "css:.who" }, { ring: "css:.who", on: "who", pad: 5 }]),
        line("Tap Sign Technical inspection.", [{ tap: "css:.sign", then: "signed", how: "down", on: "Technical" }]),
        line("Need the report? Tap More, then Print TSR.", [{ tap: "More", then: "menu", on: "More" }, { ring: "Print TSR", on: "TSR", pad: 4 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip({ upTo: "released" })
        const page = await openSlip(open, "leo", id)
        await shot(page, "slip")
        await page.getByText("Full body harness", { exact: true }).last().click()
        await page.waitForTimeout(700)
        const gc = page.getByRole("button", { name: "GC", exact: true }).first()
        await gc.click()
        await page.waitForTimeout(1800)
        const mine = page.getByRole("button", { name: "GC", exact: true }).first().locator("xpath=../..")
        await scrollTo(mine, 0.55)
        await mark(mine, "mine")
        await mark(mine.locator("xpath=.."), "both")
        await shot(page, "open")
        await page.getByText("Full body harness", { exact: true }).last().click()
        await page.waitForTimeout(700)
        await page.getByRole("button", { name: /unrated as GC/ }).click()
        await page.getByText("All rated").waitFor()
        await page.waitForTimeout(1200)
        await markLines(page)
        await mark(bar(page), "movebar")
        await shot(page, "rated")
        await openMoves(page)
        await signForm(page, { file: "harness-label.jpg", other: "Finn Demo", button: "Sign Technical inspection", shot })
        await page.waitForTimeout(6500)
        await page.keyboard.press("Escape")
        await page.waitForTimeout(900)
        await page.getByText("TG03-", { exact: false }).last().waitFor()
        await scrollTo(page.getByText("Awaiting Check by").last(), 0.05)
        await shot(page, "signed")
        await page.getByRole("button", { name: "More", exact: true }).first().click()
        await page.waitForTimeout(600)
        await shot(page, "menu")
      },
    },
    "help-transmittal-last-signatures": {
      number: "22.6",
      title: "Who signs last, so a slip can close?",
      level: "everyday",
      steps: [
        "The Warehouse or Purchasing receives the goods in Odoo first, then signs Received in Odoo by on the slip.",
        "Typing the Odoo receipt number is optional.",
        "Then two different people on the Check by list sign: Check by (1) and Check by (2).",
        "The person who made the slip can't sign Check by.",
        "The second signature closes the slip, and its maker gets a notice.",
        "A slip with only typed lines, with nothing from an order, doesn't need the Odoo step.",
      ],
      lines: [
        line("The checks are signed. First, someone must receive the goods in Odoo.", [{ person: "Dan, Purchasing", on: "checks" }, { show: "slip" }, { ring: "css:.movebar", on: "Odoo", pad: 2 }]),
        line("Then record it here. The receipt number is optional.", [{ tap: "css:.movebar", then: "odoo", how: "up", on: "record", look: "css:.ref" }, { ring: "css:.ref", on: "number", pad: 5 }]),
        line("Tap Sign, and confirm.", [{ tap: "css:.sign", then: "sure", on: "Sign" }, { ring: "css:.yes", on: "confirm", pad: 4 }]),
        line("Now the Check by list signs. That's two different people.", [{ person: "Cara, Check by list", on: "Now" }, { show: "one", how: "side", on: "Now", look: "css:.checks" }, { ring: "css:.checks", on: "two", pad: 4 }]),
        line("The person who made the slip can't be one of them.", [{ ring: "css:.first", on: "made", pad: 4 }]),
        line("When the second one signs, the slip closes.", [{ person: "Ivy, Check by list", on: "second" }, { show: "two", how: "side", on: "second", look: "css:.second" }, { tap: "css:.second", then: "closed", on: "signs", look: "Closed" }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip({ upTo: "inspected" })
        const page = await openSlip(open, "dan", id)
        await shot(page, "slip")
        await openMoves(page)
        const ref = page.getByPlaceholder("WH/IN/01234").last()
        await ref.fill("WH/IN/00241")
        await page.evaluate(() => document.activeElement?.blur())
        await mark(ref, "ref")
        const sign = inWindow(page).getByRole("button", { name: "Sign Received in Odoo by" })
        await mark(sign, "sign")
        await shot(page, "odoo")
        await sign.click()
        await page.waitForTimeout(900)
        const yes = inWindow(page).getByRole("button", { name: "Sign", exact: true })
        await mark(yes, "yes")
        await shot(page, "sure")
        await yes.click()
        await page.waitForTimeout(2500)
        const cara = await openSlip(open, "cara", id)
        await openMoves(cara)
        await step(cara, /^Check by/, 0.35)
        const first = inWindow(cara).getByRole("button", { name: "Sign Check by (1)" })
        await mark(first, "first")
        await mark(first.locator("xpath=ancestor::ul[1]"), "checks")
        await shot(cara, "one")
        await rpc("cara", "transmittal_check", { p_transmittal_id: id, p_slot: 1 })
        const ivy = await openSlip(open, "ivy", id)
        await openMoves(ivy)
        await step(ivy, /^Check by/, 0.35)
        const second = inWindow(ivy).getByRole("button", { name: "Sign Check by (2)" })
        await mark(second, "second")
        await shot(ivy, "two")
        await second.click()
        await ivy.waitForTimeout(700)
        await inWindow(ivy).getByRole("button", { name: "Sign", exact: true }).click()
        await ivy.waitForTimeout(2500)
        await ivy.keyboard.press("Escape")
        await ivy.waitForTimeout(900)
        await shot(ivy, "closed")
      },
    },
    "help-transmittal-packing-list": {
      number: "22.7",
      title: "How do I add the supplier's packing list, and print it with the slip?",
      level: "everyday",
      steps: [
        "Open the slip and find Packing List, under its lines.",
        "Press Add files and pick the supplier's list: a PDF, JPG or PNG, up to 50 MB each.",
        "Is it on the IPAS already? Press Use this file instead, if you can see the IPAS.",
        "To print, press More at the top, then Print. The packing list comes after the slip, in the same print.",
        "The person who made the slip, Purchasing and the Warehouse can add or remove files, until the slip is closed or cancelled.",
        "You can print once the slip is submitted. A draft or a cancelled slip can't be printed.",
      ],
      lines: [
        line("Did the supplier send a packing list? Keep it on the slip.", [{ show: "slip", look: "css:.packing" }, { ring: "css:.packing", on: "Keep", pad: 6 }]),
        line("Under the lines, tap Add files, and pick the PDF or the picture.", [{ tap: "Add files", then: "added", on: "Add", look: "css:.packing" }, { ring: "css:.file", on: "PDF", pad: 5 }]),
        line("To print, tap More at the top, then Print.", [{ show: "top", on: "To" }, { tap: "More", then: "menu", on: "More" }, { ring: "Print", on: "Print", pad: 5 }]),
        line("The slip comes first.", [{ show: "paper", how: "up", on: "slip" }]),
        line("The packing list comes right after it, in the same print.", [{ show: "second", how: "up", on: "packing" }, { ring: "css:.title", on: "after", pad: 4 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip()
        const page = await openSlip(open, "dan", id)
        const packing = page.locator("[role=dialog] section").filter({ hasText: /^Packing List/ }).last()
        await scrollTo(packing, 0.35)
        await mark(packing, "packing")
        await shot(page, "slip")
        const chooser = page.waitForEvent("filechooser")
        await page.getByText("Add files", { exact: true }).last().click()
        await (await chooser).setFiles([{ name: "Packing list P90501.pdf", mimeType: "application/pdf", buffer: pdf("Packing list", "North Supply - sample only", "Order P90501", "Full body harness - 30 pc - boxes 1 to 3", "Anchor point - 40 pc - boxes 4 and 5") }])
        await page.getByText("Packing list P90501.pdf").waitFor()
        await page.waitForTimeout(1500)
        await scrollTo(packing, 0.35)
        await mark(packing, "packing")
        await mark(page.getByText("Packing list P90501.pdf").last(), "file")
        await shot(page, "added")
        await scrollTo(page.getByText("Prepared Dec", { exact: false }).last(), 0.2).catch(() => {})
        await shot(page, "top")
        await page.getByRole("button", { name: "More", exact: true }).first().click()
        await page.waitForTimeout(600)
        await shot(page, "menu")
        const popup = page.waitForEvent("popup")
        await page.getByRole("menuitem", { name: "Print", exact: true }).or(page.getByText("Print", { exact: true })).last().click()
        const printed = await popup
        await printed.waitForTimeout(5000)
        const html = await printed.content()
        await (await import("node:fs/promises")).writeFile("/tmp/x-tr-print.html", html)
        await shot(await paper(page, html, { x: 0, y: 0, width: 800, height: 1130 }), "paper")
        await shot(await paper(page, html, { x: 0, y: 1130, width: 800, height: 1130 }, { title: [40, 1150, 700, 60] }), "second")
      },
    },
  }),
}
