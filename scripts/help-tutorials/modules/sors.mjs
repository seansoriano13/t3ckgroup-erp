import { functions } from "../../release-reels/recorder.mjs"
import { sales } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, put, seed } from "../seed.mjs"

const action = { label: "Open SORS", to: "/sors" }
const FIRST_NUMBER = 200

/** The five sample deals as they were, always SOR-201 to SOR-205, each at its stage for some days. */
export const fresh = async () => {
  await db((c) => c.query("select setval(pg_get_serial_sequence('public.sales_opportunities', 'serial_no'), $1)", [FIRST_NUMBER]))
  const deals = await sales()
  await db(async (c) => {
    await c.query("insert into public.crm_pipeline_stages (code, label, sort_order, is_system) values ('LEAD', 'Lead', 5, true) on conflict do nothing")
    await c.query("set session_replication_role = replica")
    const { rows } = await c.query("select id, opportunity_id, left_at, sequence, max(sequence) over (partition by opportunity_id) as last from public.sor_stage_visits order by opportunity_id, sequence")
    for (const { id, left_at, sequence, last } of rows)
      await c.query("update public.sor_stage_visits set entered_at = $2, left_at = $3 where id = $1", [id, at(-3 - 5 * (last - sequence), 10), left_at && at(-3 - 5 * (last - sequence - 1), 10)])
  })
  return deals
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

export default {
  async seed() {
    await seed()
    await fresh()
  },
  tutorials: {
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
        { text: "The colored button shows the stage it's in now.", do: [{ show: "sor", on: "colored" }, { ring: "css:.stage-chip", on: "stage", pad: 5 }] },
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
        { text: "The Deal Owner is you, unless you pick someone else. Tap Register.", do: [{ show: "owner", on: "Owner", look: "Deal owner*" }, { tap: "Register", then: "sor", how: "up", on: "Register" }] },
        { text: "The SOR opens, with its own number.", pause: 1, do: [{ ring: "SOR-206", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh()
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
        await page.waitForTimeout(2500)
        await shot(page, "sor")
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
  },
}
