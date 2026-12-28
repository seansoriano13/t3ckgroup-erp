import { sales } from "../business.mjs"
import { inWindow, paper, scrollTo } from "../screen.mjs"
import { at, db, people, seed } from "../seed.mjs"

const action = { label: "Open Flow Canvas", to: "/super-admin/flow-canvas" }

/** Where each stage stands, with room for what hangs under it. */
const PLACES = { Registered: [0, 0], "S0 Evaluation": [430, 0], "Bid Submitted": [900, 0], Awarded: [1330, 0], Delivery: [1760, 0], Completed: [2190, 0], Lost: [2190, 420] }
/** What a version keeps of the flow, as the ERP writes it. */
const PICTURE = `jsonb_build_object(
  'stages', coalesce((select jsonb_agg(to_jsonb(x) order by x.sort_order) from flow_stages x where x.flow_id = f.id), '[]'),
  'edges', coalesce((select jsonb_agg(to_jsonb(x)) from flow_edges x where x.flow_id = f.id), '[]'),
  'actions', coalesce((select jsonb_agg(to_jsonb(x)) from flow_stage_actions x join flow_stages s on s.id = x.stage_id where s.flow_id = f.id and x.archived_at is null), '[]'),
  'conditions', coalesce((select jsonb_agg(to_jsonb(x)) from stage_conditions x join flow_stages s on s.id = x.stage_id where s.flow_id = f.id and x.archived_at is null), '[]'),
  'stageFields', coalesce((select jsonb_agg(to_jsonb(x)) from flow_stage_fields x join flow_stages s on s.id = x.stage_id where s.flow_id = f.id and x.archived_at is null), '[]'),
  'formFields', '[]'::jsonb, 'followUps', '[]'::jsonb, 'access', jsonb_build_object('flow', null, 'stages', '[]'::jsonb),
  'wonStageId', f.won_stage_id, 'awardStageId', f.award_stage_id, 'contractStageId', f.contract_stage_id, 'saleTypeId', f.sale_type_id)`
/** The sample flow as it is after its first publish, 40 days ago. `draft` opens it for changes. */
export const fresh = async ({ draft = true, versions = [] } = {}) => {
  const deals = await sales()
  await db(async (c) => {
    const { ivy } = await people(c)
    await c.query("set session_replication_role = replica")
    await c.query("delete from sale_types where name in ('Client Project (copy)', 'Client-Project', 'Rental')")
    for (const [name, [x, y]] of Object.entries(PLACES)) await c.query("update flow_stages set pos_x = $2, pos_y = $3, created_at = $4 where name = $1", [name, x, y, at(-41)])
    await c.query(`update flow_snapshots s set created_at = $1, snapshot_data = ${PICTURE} from sales_flows f where f.id = s.flow_id`, [at(-40, 10)])
    for (const [i, note] of versions.entries())
      await c.query(`insert into flow_snapshots (flow_id, version, version_minor, created_by, note, created_at, snapshot_data) select f.id, 1, $1, $2, $3, $4, ${PICTURE} from sales_flows f`, [i + 1, ivy, note, at(-32 + i * 7, 10)])
    if (!draft) await c.query("update sales_flows set state = 'locked', locked_at = $1, locked_by = $2", [at(-40, 10), ivy])
  })
  return deals
}
/** Changes the draft straight in the tables, for a video that starts later in the story. */
export const change = (work) =>
  db(async (c) => {
    const flow = (await c.query("select id from sales_flows")).rows[0].id
    const stage = async (name) => (await c.query("select id from flow_stages where name = $1", [name])).rows[0]?.id
    const add = async (name, [x, y], color = "sky") => (await c.query("insert into flow_stages (flow_id, name, sort_order, pos_x, pos_y, color) values ($1, $2, 95, $3, $4, $5) returning id", [flow, name, x, y, color])).rows[0].id
    const move = (from, to) => c.query("insert into flow_edges (flow_id, from_stage_id, to_stage_id) values ($1, $2, $3)", [flow, from, to])
    await work({ c, flow, stage, add, move })
  })
/** A new stage between Registered and S0 Evaluation. */
const siteVisit = () =>
  change(async ({ stage, add, move }) => {
    const visit = await add("Site Visit", [130, 300])
    await move(await stage("Registered"), visit)
    await move(visit, await stage("S0 Evaluation"))
  })

const node = (page, name) => page.locator(".react-flow__node-stage").filter({ hasText: name }).first()
export const canvas = async (open, ready = "Tidy layout") => {
  const page = await open("ivy", "/super-admin/flow-canvas", ready)
  await node(page, "Registered").waitFor()
  await page.waitForTimeout(1500)
  return page
}
/** Brings one stage to a place on the screen, at a size that can be read, with the canvas's own buttons and scroll. */
export const view = async (page, name, { x = 60, y = 462, size = 0.8 } = {}) => {
  const scale = () => page.locator(".react-flow__viewport").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
  for (let i = 0; i < 25; i++) {
    const now = await scale()
    if (now >= size * 0.91 && now <= size * 1.1) break
    await page.locator(`.react-flow__controls-zoom${now < size ? "in" : "out"}`).click()
    await page.waitForTimeout(260)
  }
  await page.mouse.move(60, 740)
  for (let i = 0; i < 5; i++) {
    const box = await node(page, name).boundingBox()
    if (Math.abs(box.x - x) + Math.abs(box.y - y) < 4) break
    await page.mouse.wheel((box.x - x) * 2, (box.y - y) * 2)
    await page.waitForTimeout(350)
  }
}
/** Opens a stage's panel, on one of its tabs. */
export const stagePanel = async (page, name, tab) => {
  await node(page, name).evaluate((el) => el.click())
  await page.locator("aside").last().getByRole("button", { name: "Close Stage panel" }).waitFor()
  await page.locator("aside").last().evaluate((el) => (el.style.width = `${el.offsetWidth}px`)) // a recording doesn't know its limit
  if (tab) await page.locator("aside").last().getByText(tab, { exact: true }).first().click()
  await page.waitForTimeout(700)
}
const closePanel = async (page) => {
  await page.locator("aside").last().getByRole("button", { name: "Close Stage panel" }).click()
  await page.waitForTimeout(500)
}
const moveTo = async (page, name) => {
  await page.getByLabel("Add a move to another Stage").first().click()
  await page.getByRole("option", { name }).click()
  await page.waitForTimeout(1200)
}
const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
/** A name for something with no words on it, for the video to point at. */
const named = (page, label, name) => mark(page.getByRole("button", { name: label, exact: true }).first(), name)

/** Says S zero, and puts the sample flow back after each video. */
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, lines, ...rest }]) => [
      key,
      {
        ...rest,
        lines: lines.map((line) => (/\bS0\b/.test(line.text) ? { ...line, say: line.text.replace(/\bS0\b/g, "S zero") } : line)),
        async record(tools) {
          try {
            await record(tools)
          } finally {
            await fresh()
          }
        },
      },
    ]),
  )

export default {
  async seed() {
    await seed()
    await fresh()
  },
  tutorials: finished({
    "help-flow-canvas-what": {
      number: "27.1",
      title: "What is the Flow Canvas?",
      level: "basic",
      action,
      steps: [
        "The Flow Canvas is the map that every SOR follows. Only Super Admins and Flow editors have it in their menu.",
        "Each Sale Type has its own flow. Press its name at the top to see another one.",
        "A box is a stage. An arrow is a move: an SOR can go only where an arrow goes.",
        "Under a stage, on the left, is what must be done before leaving it. On the right is what happens on arrival.",
        "Press a stage to open its settings. The page works on a phone, but it's easier on a computer.",
      ],
      lines: [
        { text: "The Flow Canvas is the map that every sale follows, from the first call to the end.", do: [{ show: "page" }, { look: "css:.react-flow__viewport .react-flow__node-stage", on: "map" }] },
        { text: "Each Sale Type has its own flow. This one is Client Project.", do: [{ ring: "first:Client Project", on: "own", pad: 6 }] },
        { text: "Each box is a stage. That's a step in the sale, like Registered.", do: [{ show: "stages", on: "box", look: "css:.reg" }, { ring: "css:.reg", on: "stage", pad: 4 }] },
        { text: "An arrow is a move. A sale can only go where an arrow goes.", do: [{ show: "arrow", on: "arrow", look: "css:.arrow" }, { ring: "css:.arrow", on: "move", pad: 10 }] },
        { text: "Under a stage, you see what must be done there, and what starts when a sale arrives.", do: [{ show: "under", on: "Under", look: "css:.under" }, { ring: "css:.under", on: "done", pad: 6 }] },
        { text: "Tap a stage to see its settings.", pause: 1, do: [{ tap: "css:.reg", then: "panel", how: "up", on: "Tap" }] },
      ],
      async record({ open, shot }) {
        await fresh({ draft: false })
        const page = await canvas(open)
        await shot(page, "page")
        await view(page, "Registered")
        await mark(node(page, "Registered"), "reg")
        await shot(page, "stages")
        await view(page, "Registered", { x: -90, size: 0.8 })
        await page.evaluate(() => {
          const line = [...document.querySelectorAll(".react-flow__edge-path")].map((el) => el.getBoundingClientRect()).find((b) => b.width > 40 && b.width < 200 && b.height < 12 && b.left > 80 && b.right < 390)
          if (!line) throw new Error("no arrow in view")
          const at = document.createElement("i")
          at.className = "arrow"
          at.style.cssText = `position:fixed;pointer-events:none;left:${line.left}px;top:${line.top - 12}px;width:${line.width}px;height:24px`
          document.body.append(at)
        })
        await shot(page, "arrow")
        await page.evaluate(() => document.querySelector(".arrow").remove())
        await view(page, "Registered", { x: 190 })
        await mark(page.locator(".react-flow__node-satellite").filter({ hasText: "Client asked" }).first(), "under")
        await shot(page, "under")
        await stagePanel(page, "Registered")
        await shot(page, "panel")
      },
    },
    "help-flow-add-stage": {
      number: "27.2",
      title: "How do I add a stage to a flow?",
      level: "basic",
      action,
      steps: [
        "On the Flow Canvas, press Edit draft if the flow is published, then Edit draft again.",
        "Press Add Stage, type the name, and press Add.",
        "Open the stage that comes before it. Under Deals can move to, press Add a move to… and pick the new stage.",
        "Open the new stage and pick where a deal goes next.",
        "On a computer, you can also drag from the dot on one stage to the dot on the next.",
        "Nothing changes for anyone until you publish.",
      ],
      lines: [
        { text: "A sale needs one more step, like a site visit. Add it as a stage.", do: [{ show: "locked" }] },
        { text: "Tap Edit draft, and once more to confirm.", do: [{ tap: "Edit draft", then: "confirm", how: "up", on: "Tap" }, { tap: "Edit draft", then: "draft", how: "down", on: "confirm" }] },
        { text: "Tap Add Stage, type its name, and tap Add.", do: [{ tap: "Add Stage", then: "name", on: "Tap", look: "css:input[placeholder^=Name]" }, { show: "typed", on: "type" }, { tap: "Add", then: "added", on: "tap", look: "css:.visit" }] },
        { text: "Now open the stage before it. Under Deals can move to, pick the new one.", do: [{ show: "before", on: "open", how: "up" }, { ring: "Deals can move to", on: "Deals", up: 1, pad: 6 }, { show: "moved", on: "pick" }, { ring: "Site Visit", on: "new", pad: 8 }] },
        { text: "Then open the new stage, and pick what comes next.", do: [{ show: "after", on: "new", how: "up", look: "Deals can move to" }, { ring: "Deals can move to", on: "next", up: 1, pad: 6 }] },
        { text: "This is still a draft. It counts only after you publish it.", pause: 1, do: [{ show: "done", on: "draft", how: "down", look: "Client Project · v1.1*" }, { ring: "Client Project · v1.1*", on: "counts", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh({ draft: false })
        const page = await canvas(open)
        await view(page, "Registered", { x: 40 })
        await shot(page, "locked")
        await page.getByRole("button", { name: "Edit draft" }).click()
        await inWindow(page).getByText("Edit draft?").waitFor()
        await shot(page, "confirm")
        await inWindow(page).getByRole("button", { name: "Edit draft" }).click()
        await page.getByRole("button", { name: /^Publish/ }).waitFor()
        await page.waitForTimeout(900)
        await shot(page, "draft")
        await page.getByRole("button", { name: "Add Stage", exact: true }).click()
        await page.getByPlaceholder("Name a Stage in your own words…").waitFor()
        await shot(page, "name")
        await page.getByPlaceholder("Name a Stage in your own words…").fill("Site Visit")
        await shot(page, "typed")
        await page.getByRole("button", { name: "Add", exact: true }).click()
        await node(page, "Site Visit").waitFor()
        await view(page, "Site Visit", { x: 60, y: 480 })
        await mark(node(page, "Site Visit"), "visit")
        await shot(page, "added")
        await view(page, "Registered", { x: 40 })
        await change(({ c }) => c.query("update flow_stages set pos_x = 130, pos_y = 300 where name = 'Site Visit'"))
        const moves = () => page.locator("aside").last().getByText("Deals can move to")
        await stagePanel(page, "Registered")
        await scrollTo(moves(), 0.2)
        await shot(page, "before")
        await moveTo(page, "Site Visit")
        await shot(page, "moved")
        await closePanel(page)
        await stagePanel(page, "Site Visit")
        await moveTo(page, "S0 Evaluation")
        await scrollTo(moves(), 0.2)
        await shot(page, "after")
        await closePanel(page)
        await view(page, "Registered", { x: 24, y: 462, size: 0.42 })
        await shot(page, "done")
      },
    },
    "help-flow-publish": {
      number: "27.3",
      title: "How do I make my changes to a flow live?",
      level: "basic",
      action,
      steps: [
        "Press the Publish button. It shows the number of the next version.",
        "Read the changes. You can type a note on why you made them.",
        "Press Publish. New SORs follow the new version from now on.",
        "The ERP offers to update the SORs that are already running. Nothing moves unless you accept.",
        "If Publish is gray, the list below it says what is missing, or there is nothing new to publish.",
        "To change the flow again, press Edit draft.",
      ],
      lines: [
        { text: "You changed a flow, but it's only a draft. Publish it to make it count.", do: [{ show: "draft" }, { look: "Client Project · v1.1*", on: "draft" }] },
        { text: "The button shows the next version number. Tap it.", do: [{ ring: "Publish v1.1", on: "button", pad: 5 }, { tap: "Publish v1.1", then: "window", how: "up", on: "Tap" }] },
        { text: "Check the list of changes, and write why, so others understand it.", do: [{ ring: "css:.changes", on: "list", pad: 6 }, { show: "note", on: "write", look: "css:input[placeholder^=Why]" }] },
        { text: "Tap Publish. New sales now follow this version.", do: [{ tap: "Publish", then: "offer", how: "up", on: "Tap" }] },
        { text: "Sales already running stay as they are, unless you update them here.", do: [{ ring: "Update all SORs", on: "running", pad: 6 }, { ring: "Cancel", on: "stay", pad: 6 }] },
        { text: "The flow is locked again. To change it, tap Edit draft.", pause: 1, do: [{ show: "live", on: "locked", how: "down", look: "Client Project · v1.1*" }, { ring: "Edit draft", on: "Edit", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        await siteVisit()
        const page = await canvas(open)
        await view(page, "Registered", { x: 24, y: 462, size: 0.42 })
        await shot(page, "draft")
        await page.getByRole("button", { name: "Publish v1.1" }).click()
        await inWindow(page).getByText("Added: Site Visit", { exact: true }).waitFor()
        await mark(inWindow(page).getByText("Changes since the latest version").locator(".."), "changes")
        await shot(page, "window")
        await inWindow(page).getByPlaceholder("Why this version exists…").fill("Visit the site before we give a price")
        await shot(page, "note")
        await inWindow(page).getByRole("button", { name: "Publish", exact: true }).click()
        await page.getByText("Update all SORs", { exact: true }).waitFor()
        await page.waitForTimeout(800)
        await shot(page, "offer")
        await inWindow(page).getByRole("button", { name: "Cancel" }).click()
        await page.getByRole("button", { name: "Edit draft" }).waitFor()
        await page.waitForTimeout(800)
        await shot(page, "live")
      },
    },
  }),
}
