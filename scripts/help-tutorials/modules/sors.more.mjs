import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, db, pdf, people, put, remove, seed } from "../seed.mjs"
import { asks, chip, fresh, goTab, mark, openSor, tab } from "./sors.mjs"

const action = { label: "Open SORS", to: "/sors" }

/** What happened on one SOR today, as if it was in the morning: a video may be made at night. */
const inTheMorning = (id) =>
  db(async (c) => {
    await c.query("set session_replication_role = replica")
    const now = "now() - interval '1 hour'"
    await c.query(`update public.sales_opportunity_logs set created_at = $2::timestamptz, metadata = regexp_replace(metadata::text, '"uploadedAt": *"[^"]*"', format('"uploadedAt": "%s"', $3::text), 'g')::jsonb where opportunity_id = $1 and created_at > ${now}`, [id, at(0, 10, 15), at(0, 10, 15)])
    await c.query(`update public.sor_condition_status set satisfied_at = $2 where opportunity_id = $1 and satisfied_at > ${now}`, [id, at(0, 10, 20)])
    await c.query(`update public.sor_stage_visits set entered_at = $2 where opportunity_id = $1 and entered_at > ${now}`, [id, at(0, 10, 25)])
    await c.query(`update public.sor_stage_visits set left_at = $2 where opportunity_id = $1 and left_at > ${now}`, [id, at(0, 10, 25)])
  })
/** The menu of stages, which opens from the coloured button. */
const stages = async (page) => {
  await page.getByRole("button", { name: /^Stage:/ }).click()
  await page.waitForTimeout(1200)
}
/** The SOR's form at its Sales Reference, as the pencil opens it. `s0` is the reference and `s0-pencil` its button. */
const reference = async (page, place = 0.45) => {
  await page.getByRole("button", { name: "Edit SOR" }).click()
  await page.waitForTimeout(1800)
  await atReference(page, place)
}
const atReference = async (page, place = 0.45) => {
  const card = page.getByTestId("s0-card")
  await scrollTo(card, place)
  await mark(card, "s0")
  const pencil = page.getByRole("button", { name: /^(Edit|Add) S0$/ })
  if (await pencil.count()) await mark(pencil, "s0-pencil")
  await page.waitForTimeout(400)
}
/** Odoo's part of an S0. `state` is what Odoo answers: found, not_found or unreachable; the ERP's own functions do the rest. */
const odoo = (state, items = []) => {
  const ask = (who, sql, values) =>
    db(async (c) => {
      try {
        return { success: true, ...(await c.query(`select ${sql} as answer`, [`${who}@demo.local`, ...values])).rows[0].answer }
      } catch (error) {
        return { success: false, refused: true, message: error.message, hint: error.hint }
      }
    })
  functions["sor-sales-reference"] = ({ action: what, opportunityId, salesReference, reason }) => {
    if (what === "preview") return { success: true, preview: null }
    if (what === "recheck") return ask("ivy", "public.recheck_sales_reference($1, $2, $3)", [opportunityId, state])
    return ask("ivy", "public.set_sales_reference($1, $2, $3, $4, $5, $6)", [opportunityId, salesReference, reason ?? null, state, JSON.stringify(items)])
  }
}
const odooAsBefore = () => delete functions["sor-sales-reference"]

/**
 * Hides every amount with dots while `work` runs, even a made-up one: a recording is public, so none may be in it. A
 * recording also forgets how far a strip was scrolled sideways, so its first thing is pushed out by that much instead.
 */
async function withoutAmounts(page, work) {
  await page.evaluate(() => {
    const amount = /[₱€$]\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => found.replace(/\d/g, "•"))
    const back = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const next = dots(node.nodeValue)
      if (next !== node.nodeValue) back.push([node, "nodeValue", node.nodeValue]) && (node.nodeValue = next)
    }
    for (const el of document.querySelectorAll("[title]")) if (dots(el.title) !== el.title) back.push([el, "title", el.title]) && (el.title = dots(el.title))
    // A width that follows the screen would follow the screen the video plays on
    for (const el of document.querySelectorAll('[class*="vw"]')) {
      const width = `${el.getBoundingClientRect().width}px`
      back.push([el.style, "width", el.style.width])
      el.style.width = width
    }
    // The edge of an open menu comes from colours a recording does not keep
    for (const menu of document.querySelectorAll(".popover-enter")) {
      back.push([menu.style, "boxShadow", menu.style.boxShadow])
      menu.style.boxShadow = "0 0 0 1px rgba(0,0,0,.14), 0 14px 34px rgba(0,0,0,.28)"
    }
    for (const strip of document.querySelectorAll("*")) {
      const by = strip.scrollLeft
      const first = by > 0 && strip.firstElementChild
      if (!first) continue
      back.push([strip, "scrollLeft", by], [first.style, "marginLeft", first.style.marginLeft])
      const own = parseFloat(getComputedStyle(first).marginLeft) || 0
      strip.scrollLeft = 0
      first.style.marginLeft = `${own - by}px`
    }
    window.amountsBack = () => back.reverse().forEach(([thing, key, words]) => (thing[key] = words))
  })
  await work()
  await page.evaluate(() => window.amountsBack())
}
/** Every tutorial with its amounts hidden, and "S0" said with a zero; the caption keeps it as written. */
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, lines, ...rest }]) => [
      key,
      {
        ...rest,
        action,
        lines: lines.map((line) => (/\bS0\b/.test(line.text) ? { ...line, say: line.text.replace(/\bS0\b/g, "S zero") } : line)),
        record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) }),
      },
    ]),
  )

export default {
  async seed() {
    await seed()
    await fresh()
  },
  tutorials: finished({
    "help-sor-move-refused": {
      number: "13.15",
      title: "Why won't my SOR move to the next stage?",
      level: "tricky",
      steps: [
        "Press the Stage button. If something is missing, the next stage is faded and pressing it does nothing.",
        "Read the line under the stages. It names everything that's still missing.",
        "Go down to Needs attention and press Go beside each one. It brings you to This stage.",
        "Finish what's listed there: a file, a tick, a person or a field. If it's someone else's part, ask them.",
        "When it says Clear to move, press the Stage button again, then the next stage.",
        "Dragging the card on the Board follows the same rule. It lists what's Still outstanding, and refuses the move until that's done.",
      ],
      lines: [
        { text: "You tap the next stage, and nothing happens. Why?", do: [{ show: "sor" }, { tap: "css:.stage-chip", then: "ribbon", on: "tap", look: "css:.missing" }] },
        { text: "Read the line under the stages. It names what's still missing.", do: [{ ring: "css:.missing", on: "line", pad: 6 }] },
        { text: "The same things are in Needs attention. Tap Go beside one.", do: [{ show: "sor", on: "same", look: "Needs attention" }, { tap: "first:css:.go", then: "stage", on: "Go", look: "Signed quotation" }] },
        { text: "It brings you to This stage. Finish each thing that's listed. Here, that's a file, and a box to tick.", do: [{ ring: "css:.file", on: "file", pad: 6 }, { ring: "css:.box", on: "box", pad: 6 }] },
        { text: "Now it says Clear to move.", do: [{ show: "clear", how: "up", on: "Now" }, { ring: "first:Clear to move", on: "Clear", pad: 6 }] },
        { text: "Tap the Stage button again. This time, the next stage works.", pause: 1, do: [{ tap: "css:.stage-chip", then: "open", on: "Tap", look: "Awarded" }, { tap: "Awarded", then: "moved", on: "works", look: "css:.stage-chip" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await asks(deals.S.bid, { conditions: [["attachment", "Signed quotation", { accepts: [] }], ["tickbox", "Prices checked with the supplier"]] })
        const page = await openSor(open, "ana", deals.clinic)
        await chip(page)
        for (const go of await inWindow(page).getByRole("button", { name: /^Go/ }).all()) await mark(go, "go")
        await shot(page, "sor")
        await stages(page)
        await mark(page.getByText(/^Can't move on yet/), "missing")
        await shot(page, "ribbon")
        const again = await openSor(open, "ana", deals.clinic)
        await inWindow(again).getByRole("button", { name: /^Go/ }).first().click()
        await again.waitForTimeout(1500)
        await again.getByText("Signed quotation").last().evaluate((el) => (el.closest("li") ?? el.parentElement.parentElement).classList.add("file"))
        await again.getByText("Prices checked with the supplier").last().evaluate((el) => (el.closest("li") ?? el.parentElement.parentElement).classList.add("box"))
        await shot(again, "stage")
        await again.locator("[role=dialog] input[type=file]").first().setInputFiles({ name: "Signed quotation.pdf", mimeType: "application/pdf", buffer: pdf("Signed quotation", "Sample Clinic") })
        await again.getByText(/Satisfied by/).first().waitFor()
        await again.getByRole("button", { name: /^Certify Prices/ }).click()
        await again.waitForTimeout(900)
        await again.getByRole("button", { name: "Certify", exact: true }).last().click()
        await again.getByText("Clear to move").first().waitFor()
        await inTheMorning(deals.clinic)
        const clear = await openSor(open, "ana", deals.clinic, "This stage")
        await chip(clear)
        await shot(clear, "clear")
        await stages(clear)
        const next = clear.locator("li").filter({ hasText: /^Awarded$/ })
        await next.evaluate((el) => (el.closest(".overflow-x-auto").scrollLeft += 170))
        await clear.waitForTimeout(500)
        await shot(clear, "open")
        await next.click()
        await clear.waitForTimeout(6500)
        await chip(clear)
        await shot(clear, "moved")
      },
    },
    "help-sor-s0-locked": {
      number: "13.16",
      title: "Why can't I change the S0 anymore?",
      level: "tricky",
      steps: [
        "The S0 locks when the SOR leaves its first stage. A small lock shows beside it, and its pencil is gone.",
        "Was there no S0 yet? You can still add one later. It locks as soon as it's saved.",
        "Is the number wrong? Ask a Super Admin, and give the right number and the reason.",
        "The Super Admin presses the pencil at the top, goes down to Sales Reference, and presses the small pencil.",
        "They type the new S0 and the reason, then press Save beside it.",
        "Notes keeps the old number, the new one, the reason and the name.",
      ],
      lines: [
        { text: "You want to change the S0, but there's no pencil beside it. Only a lock.", do: [{ show: "locked", look: "css:.s0" }, { ring: "css:.s0", on: "lock", pad: 8 }] },
        { text: "It locks when the sale leaves its first stage.", do: [{ show: "top", how: "down", on: "leaves", look: "css:.stage-chip" }, { ring: "css:.stage-chip", on: "stage", pad: 6 }] },
        { text: "Is the number wrong? Ask a Super Admin. Only they can change it now.", do: [{ person: "Ivy, Super Admin", show: "ivy", on: "Super", look: "css:.s0" }, { ring: "css:.s0-pencil", on: "change", pad: 6 }] },
        { text: "They type the right S0, and the reason.", do: [{ show: "typed", on: "type", look: "css:.new-s0" }, { ring: "css:.why", on: "reason", pad: 4 }] },
        { text: "Notes keeps the old number, the new one, and the reason.", do: [{ show: "notes", how: "up", on: "Notes", look: "css:.kept" }, { ring: "css:.kept", on: "old", pad: 6 }] },
        { text: "No S0 yet? You can still add it later, but only once.", pause: 1, do: [{ person: "Ana, Deal Owner", show: "none", on: "No", look: "css:.s0" }, { ring: "css:.s0-pencil", on: "add", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        odoo("found", [["First aid cabinet", 4, 38000], ["Stretcher", 4, 27000]].map(([product_name, quantity, unit_price], i) => ({ product_name, unit: "pc", quantity, unit_price, odoo_product_id: 9001 + i, odoo_line_id: 9101 + i })))
        const page = await openSor(open, "ana", deals.clinic)
        await reference(page)
        await chip(page)
        await shot(page, "locked")
        await shot(page, "top")
        const ivy = await openSor(open, "ivy", deals.clinic)
        await reference(ivy)
        await shot(ivy, "ivy")
        await ivy.getByRole("button", { name: "Edit S0" }).click()
        await ivy.waitForTimeout(600)
        const box = ivy.getByLabel("S0", { exact: true })
        const why = ivy.getByLabel("Reason", { exact: true })
        await box.fill("S90112")
        await why.fill("Wrong number typed")
        await mark(box, "new-s0")
        await mark(why, "why")
        await atReference(ivy)
        await shot(ivy, "typed")
        await ivy.getByRole("form", { name: "Edit S0" }).getByRole("button").first().click()
        await ivy.waitForTimeout(2500)
        await inTheMorning(deals.clinic)
        const notes = await openSor(open, "ivy", deals.clinic)
        await inWindow(notes).locator("button").filter({ hasText: /^Notes/ }).first().click()
        await notes.waitForTimeout(1800)
        await mark(notes.getByText(/^Locked S0 changed/).last(), "kept")
        await shot(notes, "notes")
        await put("sales_opportunities set sales_reference = null where id = $1", [deals.clinic])
        const none = await openSor(open, "ana", deals.clinic)
        await reference(none)
        await shot(none, "none")
        odooAsBefore()
      },
    },
    "help-sor-s0-taken": {
      number: "13.17",
      title: "Why does it say my S0 is already on another SOR?",
      level: "tricky",
      steps: [
        "One S0 goes on one SOR only. The message names the project and the client that already have it.",
        "Check the number in Odoo first. You may have typed it wrong.",
        "Is it the same sale, registered twice? Keep one SOR and delete the other. A deleted SOR doesn't hold its S0 anymore.",
        "Is the number wrong on the other SOR? Its team must change it there first. If it's locked, ask a Super Admin.",
        "Are they really two sales? Make another quotation in Odoo, and use its number here.",
        "A Lost or archived SOR still holds its S0.",
      ],
      lines: [
        { text: "You type the S0, tap Save, and it refuses.", do: [{ show: "typed", look: "css:.new-s0" }, { tap: "css:.save-s0", then: "refused", on: "Save", look: "css:.refusal" }] },
        { text: "Read the message. It names the project and the client that already use this S0.", do: [{ ring: "css:.refusal", on: "message", pad: 6 }] },
        { text: "One S0 goes on one SOR only. So check the number in Odoo first.", do: [{ ring: "css:.new-s0", on: "number", pad: 6 }] },
        { text: "Is the number right? Then look for the other SOR in your List.", do: [{ show: "found", how: "side", on: "look", look: "css:.search" }, { ring: "first:Sample Harbor", on: "other", pad: 8 }] },
        { text: "If it's the same sale, registered twice, keep one, and delete the other.", do: [] },
        { text: "If they're two different sales, make a new quotation in Odoo, and use its number here.", pause: 1, do: [{ show: "new", how: "side", on: "new", look: "css:.new-s0" }, { ring: "css:.new-s0", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        odoo("found")
        const page = await openSor(open, "ana", deals.resort)
        await reference(page)
        await page.getByRole("button", { name: "Add S0" }).click()
        await page.waitForTimeout(600)
        const box = page.getByLabel("S0", { exact: true })
        const save = page.getByRole("form", { name: "Edit S0" }).getByRole("button").first()
        await box.fill("S90101")
        await mark(box, "new-s0")
        await mark(save, "save-s0")
        await atReference(page)
        await shot(page, "typed")
        await save.click()
        const refusal = page.getByRole("alert").filter({ hasText: "already on SOR" })
        await refusal.waitFor()
        await mark(refusal, "refusal")
        await page.waitForTimeout(500)
        await shot(page, "refused")
        await box.fill("S90120")
        await page.waitForTimeout(300)
        await shot(page, "new")
        const list = await open("ana", "/sors?scope=all", "Sample Harbor")
        const search = list.getByPlaceholder(/^Search number/).first()
        await search.fill("S90101")
        await mark(search, "search")
        await list.waitForTimeout(1200)
        await shot(list, "found")
        odooAsBefore()
      },
    },
  }),
}
