import { functions } from "../../release-reels/recorder.mjs"
import { sales } from "../business.mjs"
import { inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, db, pdf, people, put, remove, seed, task } from "../seed.mjs"

const action = { label: "Open SORS", to: "/sors" }
const FIRST_NUMBER = 200

/** Which old-pipeline stage counts as the first one: the ERP asks for an S0 past it. The sample data starts at another. */
const firstStage = (code) =>
  db(async (c) => {
    await c.query("set session_replication_role = replica")
    await c.query("update public.crm_pipeline_stages set is_default = false where is_default")
    await c.query("update public.crm_pipeline_stages set is_default = true where code = $1", [code])
  })
/** The five sample deals as they were, always SOR-201 to SOR-205, each at its stage for some days. */
export const fresh = async () => {
  await firstStage("PROPOSAL_SUBMITTED")
  await db((c) => c.query("select setval(pg_get_serial_sequence('public.sales_opportunities', 'serial_no'), $1)", [FIRST_NUMBER]))
  const deals = await sales()
  await db(async (c) => {
    await c.query("insert into public.crm_pipeline_stages (code, label, sort_order, is_system) values ('LEAD', 'Lead', 5, true) on conflict do nothing")
    await c.query("set session_replication_role = replica")
    await c.query("update public.sales_opportunities set status = 'LEAD'")
    const { rows } = await c.query("select id, opportunity_id, left_at, sequence, max(sequence) over (partition by opportunity_id) as last from public.sor_stage_visits order by opportunity_id, sequence")
    for (const { id, left_at, sequence, last } of rows)
      await c.query("update public.sor_stage_visits set entered_at = $2, left_at = $3 where id = $1", [id, at(-3 - 5 * (last - sequence), 10), left_at && at(-3 - 5 * (last - sequence - 1), 10)])
  })
  return deals
}
/** What a stage of the sample Sales Flow asks for, in the flow and in the version of it that the deals run. */
export const asks = (stage, { conditions = [], fields = [], followUp } = {}) =>
  db(async (c) => {
    await c.query("set session_replication_role = replica")
    const old = at(-60)
    await c.query("delete from public.stage_conditions where stage_id = $1", [stage])
    for (const [i, [kind, label, config = {}]] of conditions.entries())
      await c.query("insert into public.stage_conditions (stage_id, kind, label, is_required, sort_order, config, created_at) values ($1, $2, $3, true, $4, $5, $6)", [stage, kind, label, i, JSON.stringify(config), old])
    for (const [i, [label, type]] of fields.entries())
      await c.query("insert into public.flow_stage_fields (stage_id, label, source, field_type, is_required, sort_order, created_at) values ($1, $2, 'custom', $3, true, $4, $5)", [stage, label, type, i, old])
    const cadence = followUp ? [{ id: stage, enabled: true, everyDays: followUp, proofRequired: true, recipients: [{ type: "role", role: "deal_owner" }] }] : []
    await c.query(
      `update public.flow_snapshots set snapshot_data = snapshot_data || jsonb_build_object('followUps', $1::jsonb,
         'conditions', coalesce((select jsonb_agg(to_jsonb(x)) from public.stage_conditions x), '[]'), 'stageFields', coalesce((select jsonb_agg(to_jsonb(x)) from public.flow_stage_fields x), '[]'))
       where id = (select flow_snapshot_id from public.sales_opportunities where client_name = 'Sample Clinic')`,
      [JSON.stringify(cadence)],
    )
  })
/** Moves the open SOR through its own Stage button. */
const move = async (page, to) => {
  await page.getByRole("button", { name: /^Stage:/ }).click()
  await page.waitForTimeout(900)
  await page.locator("li").filter({ hasText: new RegExp(`^${to}$`) }).click()
  await page.waitForTimeout(6000)
}
/** One SOR's window, on one of its tabs. */
export const openSor = async (open, who, id, tab) => {
  const page = await open(who, `/sors?open=sor:${id}`)
  await page.getByRole("button", { name: /^Stage:/ }).waitFor()
  await page.waitForTimeout(1600)
  if (tab) await goTab(page, tab)
  return page
}
/** The tab `name`, moved into sight in its strip and given a name for the finger. */
export const tab = async (page, name) => {
  const target = inWindow(page).locator("button").filter({ hasText: new RegExp(`^${name}\\s*\\d*$`) }).first()
  await target.evaluate((el) => {
    el.classList.add("tab-at")
    el.scrollIntoView({ inline: "center", block: "nearest" })
  })
  await page.waitForTimeout(350)
  return target
}
export const goTab = async (page, name) => {
  await (await tab(page, name)).click()
  await page.waitForTimeout(1500)
}
export const mark = (locator, name) => locator.evaluate((el, cls) => el.classList.add(cls), name)
/** The coloured stage button at the top, as `css:.stage-chip`. */
export const chip = async (page) => {
  const stage = page.getByRole("button", { name: /^Stage:/ })
  await mark(stage, "stage-chip")
  return stage
}
/** Picks from a drop-down of the Register form. */
const pick = async (page, box, option) => {
  await box.click()
  await page.waitForTimeout(400)
  await page.getByText(option, { exact: true }).last().click()
  await page.waitForTimeout(500)
}

/** Odoo's part of an S0: it has S90105, with three products, and the ERP's own save step does the rest. */
const odooHasS0 = () => {
  functions["sor-sales-reference"] = async ({ action: ask, opportunityId, salesReference }) => {
    if (ask === "recheck") return { success: true, odoo_state: "found" }
    if (ask === "preview") return { success: true, preview: null }
    const items = [["Rescue tube", 10, 9000], ["Throw bag", 6, 2500], ["Lifeguard whistle", 12, 300]].map(([product_name, quantity, unit_price], i) => ({ product_name, unit: "pc", quantity, unit_price, odoo_product_id: 9001 + i, odoo_line_id: 9101 + i }))
    return db(async (c) => ({ success: true, ...(await c.query("select public.set_sales_reference('ana@demo.local', $1, $2, null, 'found', $3) as saved", [opportunityId, salesReference, JSON.stringify(items)])).rows[0].saved }))
  }
}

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
    "help-sor-stages": {
      number: "13.1",
      title: "What is an SOR?",
      level: "basic",
      action,
      steps: [
        "An SOR is one possible sale: one client and one project. The letters stand for Sales Opportunity Registration.",
        "It gets its own number, like SOR-201, when someone registers it.",
        "It moves through stages, for example Registered, Bid Submitted, Awarded, then Delivery.",
        "The stages depend on the Sale Type, so yours may have other names.",
        "The products, files, notes and tasks of the sale stay inside its SOR.",
      ],
      lines: [
        { text: "An SOR is one sale you're working on. One client, and one project.", do: [{ show: "list" }, { ring: ["first:Sample Harbor", "first:Rescue kit for the pier"], on: "client", pad: 8 }] },
        { text: "The letters stand for Sales Opportunity Registration. Each one gets its own number.", do: [{ ring: "first:SOR-201", on: "number", pad: 6 }] },
        { text: "A sale moves through stages, from the first call to the delivery. For example, like these.", do: [{ rows: [["Registered", "The sale is on record"], ["Bid Submitted", "The client has our offer"], ["Awarded", "The client said yes"], ["Delivery", "The items are on the way"]], on: ["stages", "first", "delivery", "example"] }] },
        { text: "The colored button shows the stage it's in now.", do: [{ show: "sor", on: "colored", look: "css:.stage-chip" }, { ring: "css:.stage-chip", on: "stage", pad: 5 }] },
        { text: "The products, the files, and everyone's notes on that sale stay in here.", pause: 1, do: [{ wide: true }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const list = await open("ana", "/sors?employee=ALL", "Sample Harbor")
        await scrollTo(list.getByText("Sample Harbor").first(), 0.45)
        await shot(list, "list")
        const page = await openSor(open, "ana", deals.harbor)
        await chip(page)
        await shot(page, "sor")
      },
    },
    "help-sor-register": {
      number: "13.2",
      title: "How do I register an SOR?",
      level: "basic",
      action,
      steps: [
        "In SORS, press Register SOR. You see this button only if you may register one.",
        "Pick the Sale Type. It decides which fields and stages the SOR has.",
        "Is there an Odoo quotation already? Type its number under Sales Reference. If not, leave it blank.",
        "Pick the Lead Source, and type the Company, Contact Person and Project.",
        "Under Product List, press Add Item for each product, if you know them already.",
        "Check the Deal Owner, then press Register. The new SOR opens with its own number.",
      ],
      lines: [
        { text: "Did a client ask about a project? Register it before you send any quotation.", do: [{ show: "page" }] },
        { text: "Tap Register SOR. Then pick the Sale Type first.", do: [{ tap: "Register SOR", then: "form", how: "up", on: "Register" }, { ring: "Client Project", on: "Type", pad: 8 }] },
        { text: "No quotation in Odoo yet? Leave the Sales Reference blank.", do: [{ show: "details", on: "No", look: "Sales reference" }, { ring: "Sales reference", on: "Reference", pad: 10 }] },
        { text: "Say where the lead came from. Then type the company, the contact person, and the project.", do: [{ show: "filled", on: "Say", look: "Lead source*" }, { look: "Contact person*", on: "company" }] },
        { text: "The Deal Owner is you, unless you pick someone else. Tap Register.", do: [{ show: "owner", on: "Owner", look: "Deal owner*" }, { tap: "Register", then: "sor", how: "up", on: "Register", look: "SOR-206" }] },
        { text: "The SOR opens, with its own number.", pause: 1, do: [{ ring: "SOR-206", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        await firstStage("LEAD")
        const page = await open("ana", "/sors", "Register SOR")
        await page.waitForTimeout(1200)
        await shot(page, "page")
        await page.getByRole("button", { name: "Register SOR" }).click()
        await page.waitForTimeout(1200)
        const form = inWindow(page)
        await pick(page, form.getByText("Select sale type…"), "Client Project")
        await shot(page, "form")
        await scrollTo(form.getByText(/^Sales reference/i).first(), 0.2)
        await page.waitForTimeout(300)
        await shot(page, "details")
        await pick(page, form.getByText("Select lead source…"), "Referral")
        await form.getByPlaceholder("e.g. Acme Corp").fill("Sample Marina")
        await form.getByPlaceholder("e.g. Juan Dela Cruz").fill("Sample Contact")
        await form.getByPlaceholder("e.g. 2 Units Boom Lift").fill("Life vests for the boats")
        await scrollTo(form.getByText(/^Lead source/i).first(), 0.15)
        await page.waitForTimeout(300)
        await shot(page, "filled")
        await scrollTo(form.getByText(/^Deal owner/i).first(), 0.3)
        await page.waitForTimeout(300)
        await shot(page, "owner")
        await form.getByRole("button", { name: /^Register$/ }).click()
        await page.getByRole("button", { name: /^Stage:/ }).waitFor()
        await page.waitForTimeout(6000)
        await shot(page, "sor")
        await firstStage("PROPOSAL_SUBMITTED")
      },
    },
    "help-sor-window": {
      number: "13.3",
      title: "What are all the tabs in an SOR?",
      level: "basic",
      action,
      steps: [
        "Summary: the stage it's in, what needs attention, the deal team and the key facts.",
        "This stage: what to finish before it can move, and the tasks of the stage.",
        "Products: the items, their quantity and price.",
        "PMS: the buying side, from the S0 Evaluation to the purchase request.",
        "History: every stage it went through. Commission: your own share.",
        "Notes: talk with the team and share files. Type @ to call someone in.",
      ],
      lines: [
        { text: "You open an SOR, and there are many tabs. Here's what each one is for.", do: [{ show: "summary" }] },
        { text: "Summary tells you the stage, and what needs attention.", do: [{ ring: "css:.stage-chip", on: "stage", pad: 5 }, { ring: ["Needs attention", "Nothing needs attention*"], on: "attention", pad: 8 }] },
        { text: "This stage shows what you must finish before it can move on.", do: [{ show: "stage", how: "side", on: "This" }] },
        { text: "Products lists the items and their prices. PMS is for the buying.", do: [{ show: "products", how: "side", on: "Products" }, { ring: "css:.tab-pms", on: "PMS", pad: 4 }] },
        { text: "History shows every stage it went through.", do: [{ show: "history", how: "side", on: "History" }] },
        { text: "And in Notes, you talk with the team about this sale.", pause: 1, do: [{ show: "notes", how: "up", on: "Notes" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await db(async (c) => {
          const id = await people(c)
          await c.query("set session_replication_role = replica")
          await c.query("delete from public.sales_opportunity_logs where opportunity_id = $1", [deals.clinic])
          for (const [i, [who, words]] of [["ana", "The client wants the cabinets by the end of the month."], ["hugo", "Good. Please call them again on Friday."]].entries())
            await c.query("insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, created_at) values ($1, $2, 'COMMENT', $3, $4)", [deals.clinic, id[who], words, at(-1, 14 + i, 10)])
        })
        const page = await openSor(open, "ana", deals.clinic)
        await chip(page)
        await shot(page, "summary")
        await goTab(page, "This stage")
        await shot(page, "stage")
        await goTab(page, "Products")
        await mark(inWindow(page).locator("button").filter({ hasText: /^PMS$/ }).first(), "tab-pms")
        await shot(page, "products")
        await goTab(page, "History")
        await shot(page, "history")
        await inWindow(page).locator("button").filter({ hasText: /^Notes/ }).first().click()
        await page.waitForTimeout(1500)
        await shot(page, "notes")
      },
    },
    "help-sor-find": {
      number: "13.4",
      title: "Where do I find my SORs?",
      level: "basic",
      action,
      steps: [
        "My work: the SORs you're part of. Needs you is on top, and Your move says what to do.",
        "Press My work at the top to change the view.",
        "List: every SOR you have full access to. Search a number, a client or a project, or press Filters.",
        "Board: the same SORs, stage by stage. Pick a Sales Flow first.",
        "Were you only called in to help? Then that SOR shows in My work, not in the List.",
      ],
      lines: [
        { text: "Looking for your SORs? Start with My work.", do: [{ show: "mine" }, { ring: "css:.view", on: "work", pad: 5 }] },
        { text: "On top are the ones that need you. Your move says what to do.", do: [{ ring: "Needs you*", on: "top", pad: 4 }, { ring: "css:.move", on: "move", pad: 8 }] },
        { text: "Watching holds the others you're part of.", do: [{ ring: "Watching*", on: "Watching", pad: 4 }] },
        { text: "Tap My work, and pick List, to look for any sale you may open.", do: [{ tap: "css:.view", then: "views", on: "Tap" }, { tap: "List", then: "list", on: "List" }] },
        { text: "Type the client, the project, or the number.", do: [{ show: "found", on: "client", look: "css:.search" }] },
        { text: "Or pick Board, to see your sales stage by stage.", pause: 1, do: [{ show: "board", how: "side", on: "Board" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await remove("tasks where project_title = 'Send the revised offer'")
        const job = await task("ana", "Send the revised offer", { words: "The client asked for one more cabinet.", status: "INCOMPLETE", category: "S-QUOTE" })
        await put("tasks set opportunity_id = $2, created_at = $3, start_at = $3, end_at = null where id = $1", [job, deals.clinic, at(-1, 9)])
        const page = await open("ana", "/sors?scope=mine", "Needs you")
        await page.waitForTimeout(1200)
        const view = page.locator("[aria-label=View]").first()
        await mark(view, "view")
        await mark(page.getByText("Send the revised offer").first(), "move")
        await shot(page, "mine")
        await view.click()
        await page.waitForTimeout(500)
        await shot(page, "views")
        await page.getByText("List", { exact: true }).last().click()
        await page.getByText("Sample Harbor").first().waitFor()
        await page.waitForTimeout(1200)
        await shot(page, "list")
        const search = page.getByPlaceholder(/^Search number/).first()
        await search.fill("clinic")
        await mark(search, "search")
        await page.waitForTimeout(900)
        await shot(page, "found")
        await search.fill("")
        await page.locator("[aria-label=View]").first().click()
        await page.waitForTimeout(400)
        await page.getByText("Board", { exact: true }).last().click()
        await page.waitForTimeout(1500)
        await page.getByRole("button", { name: "Client Project" }).last().click()
        await page.waitForTimeout(2000)
        await shot(page, "board")
        await remove("tasks where id = $1", [job])
      },
    },
    "help-sor-move": {
      number: "13.5",
      title: "How do I move an SOR to the next stage?",
      level: "basic",
      action,
      steps: [
        "Open the SOR. Clear to move means nothing is missing.",
        "Does it say Blocked? Open This stage and finish what is listed there.",
        "Press the Stage button, then press the next stage. It moves right away.",
        "The new stage may start work of its own, so check This stage again.",
        "Moved it by mistake? Press the Stage button, then Revert to last stage. The one who moved it, the Deal Owner and Super Admins can do this.",
      ],
      lines: [
        { text: "Is this sale ready for its next stage?", do: [{ show: "sor" }] },
        { text: "Look beside the stage. Clear to move means nothing is missing.", do: [{ ring: "Clear to move", on: "Clear", pad: 6 }] },
        { text: "If it says Blocked, open This stage, and finish what's listed there.", do: [{ ring: "This stage", on: "open", pad: 6 }] },
        { text: "Now tap the Stage button, then the stage you want.", do: [{ tap: "css:.stage-chip", then: "ribbon", on: "tap" }, { tap: "S0 Evaluation", then: "moved", on: "want", look: "css:.stage-chip" }] },
        { text: "It moves right away.", do: [{ ring: "css:.stage-chip", on: "moves", pad: 6 }] },
        { text: "Was it a mistake? Tap the Stage button again, then Revert to last stage.", pause: 1, do: [{ tap: "css:.stage-chip", then: "again", on: "Tap" }, { ring: "Revert to last stage", on: "Revert", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await openSor(open, "ana", deals.harbor)
        const stage = await chip(page)
        await shot(page, "sor")
        await stage.click()
        await page.waitForTimeout(900)
        await shot(page, "ribbon")
        await page.locator("li").filter({ hasText: /^S0 Evaluation$/ }).click()
        await page.waitForTimeout(6000)
        await chip(page)
        await shot(page, "moved")
        await page.getByRole("button", { name: /^Stage:/ }).click()
        await page.waitForTimeout(1200)
        await shot(page, "again")
      },
    },
    "help-sor-s0": {
      number: "13.6",
      title: "How do I add the S0 to an SOR?",
      level: "everyday",
      action,
      steps: [
        "The S0 is the number of the Odoo quotation or sales order, like S01237. One S0 goes on one SOR only.",
        "Open the SOR and press the pencil at the top.",
        "Go down to Sales Reference and press the small pencil beside No S0.",
        "Type the number and press Save beside it. The S0 is saved at once, and its products come in from Odoo.",
        "You can change the S0 while the SOR is in its first stage. After that it's locked, and only a Super Admin can change it.",
      ],
      lines: [
        { text: "You made the quotation in Odoo. Now put its number, the S0, on your SOR.", do: [{ show: "sor" }] },
        { text: "Tap the pencil at the top. Go down to Sales Reference, and tap the small pencil.", do: [{ tap: "css:.edit-sor", then: "form", on: "pencil", how: "up", look: "Sales reference" }, { tap: "css:.add-s0", then: "typing", on: "small", look: "Sales reference" }] },
        { text: "Type the S0, and tap Save beside it.", do: [{ show: "typed", on: "Type", look: "css:.s0-box" }, { tap: "css:.save-s0", then: "saved", on: "Save", look: "Sales reference" }] },
        { text: "The ERP finds it in Odoo, and brings in the products.", do: [{ show: "products", how: "side", on: "brings" }] },
        { text: "Check the number well. It locks when the sale leaves its first stage.", pause: 1, do: [{ ring: "first:S90105", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        odooHasS0()
        const page = await openSor(open, "ana", deals.resort)
        const edit = page.getByRole("button", { name: "Edit SOR" })
        await mark(edit, "edit-sor")
        await shot(page, "sor")
        await edit.click()
        await page.waitForTimeout(1800)
        const add = page.getByRole("button", { name: "Add S0" })
        await scrollTo(add, 0.45)
        await mark(add, "add-s0")
        await page.waitForTimeout(400)
        await shot(page, "form")
        await add.click()
        await page.waitForTimeout(700)
        const box = page.getByLabel("S0", { exact: true })
        const form = page.getByRole("form", { name: "Edit S0" })
        await scrollTo(box, 0.45)
        await mark(box, "s0-box")
        await mark(form.getByRole("button").first(), "save-s0")
        await page.waitForTimeout(300)
        await shot(page, "typing")
        await box.fill("S90105")
        await shot(page, "typed")
        await form.getByRole("button").first().click()
        await page.waitForTimeout(6500)
        await scrollTo(page.getByText(/^Sales reference$/i).last(), 0.45)
        await page.waitForTimeout(300)
        await shot(page, "saved")
        await inWindow(page).getByRole("button", { name: "Cancel" }).first().click()
        await page.waitForTimeout(800)
        await goTab(page, "Products")
        await shot(page, "products")
        delete functions["sor-sales-reference"]
      },
    },
    "help-sor-blocked": {
      number: "13.7",
      title: "What does a stage want before I can move?",
      level: "everyday",
      action,
      steps: [
        "Blocked and a number beside the stage means that many things are missing. Open This stage to see them.",
        "A file: press Attach File, or pick one that is already in the SOR.",
        "A tick: press the box, then Certify. It records your name, so tick it only when it's really done.",
        "A person: pick a name and press Assign.",
        "A field: type the answer and press Save.",
        "When nothing is missing, it says Clear to move. Anything marked Optional can stay open.",
      ],
      lines: [
        { text: "This sale says Blocked. So what's still missing?", do: [{ show: "blocked" }, { ring: "Blocked: 4", on: "Blocked", pad: 6 }] },
        { text: "Open This stage. For a file, tap Attach File.", do: [{ tap: "This stage", then: "stage", on: "Open" }, { tap: "Attach File", then: "filed", on: "Attach", look: "Signed quotation" }] },
        { text: "For a box, tap it only when it's done. It asks you to certify, and saves your name.", do: [{ tap: "css:.tick", then: "certify", on: "tap", look: "Certify*" }, { ring: "Certify", on: "certify", pad: 6 }] },
        { text: "For a person, pick a name, and tap Assign.", do: [{ show: "person", on: "person", look: "css:.assign" }, { ring: "css:.assign", on: "Assign", pad: 6 }] },
        { text: "For a field, type the answer, and tap Save.", do: [{ show: "field", on: "field", look: "css:.save-field" }, { ring: "css:.save-field", on: "Save", pad: 6 }] },
        { text: "Now it's clear to move.", pause: 1, do: [{ show: "clear", how: "up", on: "Now" }, { ring: "first:Clear to move", on: "clear", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await asks(deals.S.bid, {
          conditions: [["attachment", "Signed quotation", { accepts: [] }], ["tickbox", "Prices checked with the supplier"], ["assignment", "Who will visit the site"]],
          fields: [["Bid number of the client", "text"]],
        })
        const page = await openSor(open, "ana", deals.clinic)
        await shot(page, "blocked")
        await goTab(page, "This stage")
        await shot(page, "stage")
        await page.locator("[role=dialog] input[type=file]").first().setInputFiles({ name: "Signed quotation.pdf", mimeType: "application/pdf", buffer: pdf("Signed quotation", "Sample Clinic") })
        await page.getByText(/Satisfied by/).first().waitFor()
        await page.waitForTimeout(6000)
        const tick = page.getByRole("button", { name: /^Certify Prices/ })
        await mark(tick, "tick")
        await shot(page, "filed")
        await tick.click()
        await page.waitForTimeout(900)
        await withNotice(page)
        await shot(page, "certify")
        await page.getByRole("button", { name: "Certify", exact: true }).last().click()
        await page.waitForTimeout(3500)
        await page.getByText(/^Assign Member/).click()
        await page.waitForTimeout(500)
        await page.getByText("Leo Demo", { exact: true }).last().click()
        await page.waitForTimeout(500)
        const assign = page.getByRole("button", { name: "Assign", exact: true })
        await mark(assign, "assign")
        await scrollTo(assign, 0.5)
        await page.waitForTimeout(300)
        await shot(page, "person")
        await assign.click()
        await page.waitForTimeout(3000)
        await page.getByPlaceholder(/^Enter bid number/).fill("SB-2026-14")
        const save = inWindow(page).getByRole("button", { name: "Save", exact: true }).last()
        await mark(save, "save-field")
        await scrollTo(save, 0.5)
        await page.waitForTimeout(300)
        await shot(page, "field")
        await save.click()
        await page.waitForTimeout(6500)
        await scrollTo(page.getByText(/^What blocks this stage$/i), 0.02)
        await page.waitForTimeout(300)
        await shot(page, "clear")
      },
    },
    "help-sor-create-skip": {
      number: "13.8",
      title: "What do Create and Skip mean on an SOR?",
      level: "everyday",
      action,
      steps: [
        "Some stages make a task, a Group Task or an S0 Evaluation. Some of them ask one person first.",
        "If that's you, the SOR says so under Needs attention. Press Go.",
        "Read what will be made, and for whom.",
        "Create makes it now. The people in it get it in their tasks.",
        "Skip makes nothing this time. History keeps that you skipped it.",
      ],
      lines: [
        { text: "This sale is now Awarded, and it's waiting for you.", do: [{ show: "summary" }, { ring: "css:.waits", on: "waiting", pad: 6 }] },
        { text: "Tap Go.", do: [{ tap: "Go", then: "stage", on: "Go" }] },
        { text: "The ERP can make the next task for you. Here, it's a Group Task to prepare the delivery.", do: [{ ring: "css:.offer", on: "Here", pad: 6 }] },
        { text: "Tap Create, and it's made. The people in it get their parts right away.", do: [{ tap: "Create", then: "made", on: "Create", look: "css:.made" }, { ring: "css:.made", on: "people", pad: 6 }] },
        { text: "Don't need it this time? Tap Skip, and nothing is made.", pause: 1, do: [{ show: "stage", on: "Don't" }, { ring: "Skip", on: "Skip", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await openSor(open, "ana", deals.clinic)
        await move(page, "Awarded")
        const waits = page.getByText(/waiting for your Create or Skip/)
        await waits.waitFor()
        await mark(waits, "waits")
        await scrollTo(waits, 0.5)
        await page.waitForTimeout(300)
        await shot(page, "summary")
        await page.getByRole("button", { name: "Go", exact: true }).first().click()
        const create = page.getByRole("button", { name: "Create", exact: true })
        await create.waitFor()
        await page.waitForTimeout(1200)
        await create.evaluate((el) => el.parentElement.parentElement.classList.add("offer"))
        await shot(page, "stage")
        await create.click()
        const made = inWindow(page).getByText(/^Prepare the delivery/).last()
        await page.waitForTimeout(8000)
        await made.evaluate((el) => (el.closest("button") ?? el.parentElement).classList.add("made"))
        await shot(page, "made")
      },
    },
    "help-sor-follow-up": {
      number: "13.9",
      title: "How do I log a follow-up on an SOR?",
      level: "everyday",
      action,
      steps: [
        "Some stages remind you to follow up with the client every few days.",
        "Open the SOR, press This stage, and go down to Follow-up. It shows when the next reminder is due.",
        "Press Log follow-up and type what happened.",
        "Press Choose file and add your proof, like a picture of the chat. Most stages ask for one.",
        "Press Log follow-up. The next reminder counts from now, and the note is in Notes.",
      ],
      lines: [
        { text: "You called the client. Now log it, so the reminder stops.", do: [{ show: "stage", look: "css:.due" }] },
        { text: "In This stage, go down to Follow-up. Here's when it's due.", do: [{ ring: "css:.due", on: "due", pad: 6 }] },
        { text: "Tap Log follow-up. Type what happened.", do: [{ tap: "Log follow-up", then: "form", on: "Tap" }, { show: "typed", on: "Type" }] },
        { text: "Then add a file as proof, like a screenshot of your chat.", do: [{ show: "proof", on: "file" }, { ring: "Client reply.pdf", on: "proof", pad: 8 }] },
        { text: "Tap Log follow-up again.", do: [{ tap: "Log follow-up", then: "done", on: "Tap", look: "css:.due" }] },
        { text: "The next reminder now counts from today.", pause: 1, do: [{ ring: "css:.due", on: "reminder", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await asks(deals.S.bid, { followUp: 4 })
        const page = await openSor(open, "ana", deals.clinic, "This stage")
        const due = async (on) => {
          const line = on.getByText(/^Next reminder due/)
          await scrollTo(line, 0.5)
          await mark(line, "due")
          await on.waitForTimeout(300)
        }
        await due(page)
        await shot(page, "stage")
        await page.getByRole("button", { name: "Log follow-up" }).click()
        await page.waitForTimeout(700)
        await shot(page, "form")
        const form = inWindow(page)
        await form.getByPlaceholder("What happened? (optional)").fill("Called the clinic. They will answer on Friday.")
        await shot(page, "typed")
        await form.locator("input[type=file]").setInputFiles({ name: "Client reply.pdf", mimeType: "application/pdf", buffer: pdf("Reply from the client") })
        await page.waitForTimeout(500)
        await shot(page, "proof")
        await form.getByRole("button", { name: "Log follow-up" }).click()
        await page.getByText(/Follow-up logged/).first().waitFor()
        // As if it was logged in the morning
        await put("sales_opportunity_logs set created_at = $2 where opportunity_id = $1 and metadata->>'event' = 'FOLLOW_UP_LOGGED'", [deals.clinic, at(0, 10, 15)])
        const after = await openSor(open, "ana", deals.clinic, "This stage")
        await due(after)
        await shot(after, "done")
      },
    },
  }),
}
