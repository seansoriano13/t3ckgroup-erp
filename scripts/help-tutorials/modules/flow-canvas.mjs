import { sales } from "../business.mjs"
import { inWindow, paper, scrollTo, withNotice } from "../screen.mjs"
import { at, db, people, seed } from "../seed.mjs"
import { hideAmounts } from "./ipas.mjs"
import { openSor } from "./sors.mjs"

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
    await c.query("delete from sale_types where name like 'Client Project (copy)%'")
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

const panel = (page) => page.locator("aside").last()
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
  await panel(page).getByRole("button", { name: "Close Stage panel" }).waitFor()
  await panel(page).evaluate((el) => (el.style.width = `${el.offsetWidth}px`)) // a recording doesn't know its limit
  if (tab) await panel(page).getByText(tab, { exact: true }).first().click()
  await page.waitForTimeout(700)
}
const closePanel = async (page) => {
  await panel(page).getByRole("button", { name: "Close Stage panel" }).click()
  await page.waitForTimeout(500)
}
const moveTo = async (page, name) => {
  await page.getByLabel("Add a move to another Stage").first().click()
  await page.getByRole("option", { name }).click()
  await page.waitForTimeout(1200)
}
/** Fills the task of an action, in the same form that staff use to log a task. */
const taskForm = async (page, shot) => {
  const form = page // this one is a drawer, not a window
  const title = form.locator("[contenteditable=true]").first()
  await title.waitFor()
  await page.waitForTimeout(700)
  await title.click()
  await page.keyboard.type("Confirm the delivery date: ")
  const chip = form.getByRole("button", { name: "Project Title" }).first()
  await mark(chip, "title")
  await shot(page, "form")
  await chip.click()
  await page.waitForTimeout(400)
  await shot(page, "named")
  await form.getByText("Myself").first().click()
  await page.getByText("Ana Demo", { exact: true }).last().click()
  await page.waitForTimeout(400)
  await form.getByText(/^Category/).first().click()
  await page.getByText(/^S-CALL/).first().click()
  await page.waitForTimeout(400)
  await scrollTo(form.getByText("Require confirmation before running"), 0.35)
  await shot(page, "who")
}
const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
/** A name for something with no words on it, for the video to point at. */
const named = (page, label, name) => mark(page.getByRole("button", { name: label, exact: true }).first(), name)

/** Publishes the draft, up to the window that offers to update the running sales. */
const publish = async (page) => {
  await page.getByRole("button", { name: /^Publish v/ }).click()
  await inWindow(page).getByText("Changes since the latest version").waitFor()
  await page.waitForTimeout(600)
  await inWindow(page).getByRole("button", { name: "Publish", exact: true }).click()
}
/** The page on a computer, where the list of versions is. A phone has no room for it. */
const onPc = async (open) => {
  const page = await open("ivy", "/super-admin/flow-canvas", "Tidy layout")
  await page.setViewportSize({ width: 1700, height: 1000 })
  await page.reload()
  await page.getByText("Versions", { exact: true }).waitFor()
  await page.waitForTimeout(2500)
  return page
}
/** Where the list of versions stands on a computer. */
const RAIL = { x: 0, y: 105, width: 390, height: 844, of: "Versions" }
/** A part of the computer's screen, the size of the phone, with the places in `marks` to point at. */
const cut = async (page, { of, ...clip }, marks = {}) => {
  if (of) clip.x = (await page.getByText(of, { exact: true }).boundingBox()).x - 45
  await page.waitForTimeout(600)
  const places = {}
  for (const [name, target] of Object.entries(marks)) {
    const box = await target.boundingBox()
    places[name] = [box.x - clip.x, box.y - clip.y, box.width, box.height]
  }
  const data = (await page.screenshot({ type: "jpeg", quality: 90, clip })).toString("base64")
  return paper(page, `<body style="margin:0"><img src="data:image/jpeg;base64,${data}" style="display:block;width:${clip.width}px"></body>`, { ...clip, x: 0, y: 0 }, places)
}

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
        { text: "Under a stage, on the left, is what must be done there. On the right is what starts by itself when a sale arrives.", do: [{ show: "under", on: "Under", look: "css:.under" }, { ring: "css:.under", on: "must", pad: 6 }, { show: "arrives", on: "right", look: "css:.starts" }, { ring: "css:.starts", on: "itself", pad: 6 }] },
        { text: "Tap a stage to see its settings.", pause: 1, do: [{ show: "again", on: "Tap", look: "css:.reg" }, { tap: "css:.reg", then: "panel", how: "up", on: "see" }] },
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
        await view(page, "Awarded", { x: -20, size: 0.5 })
        await mark(page.locator(".react-flow__node-satellite").filter({ hasText: "Prepare" }).first(), "starts")
        await shot(page, "arrives")
        await view(page, "Registered", { x: 60 })
        await shot(page, "again")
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
        const moves = () => panel(page).getByText("Deals can move to")
        await stagePanel(page, "Registered")
        await scrollTo(moves(), 0.02)
        await shot(page, "before")
        await moveTo(page, "Site Visit")
        await shot(page, "moved")
        await closePanel(page)
        await stagePanel(page, "Site Visit")
        await moveTo(page, "S0 Evaluation")
        await scrollTo(moves(), 0.02)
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
        "If the Publish button is gray, the list below it says what is missing.",
        "To change the flow again, press Edit draft.",
      ],
      lines: [
        { text: "You changed a flow, but it's only a draft. Publish it to make it count.", do: [{ show: "draft" }, { look: "Client Project · v1.1*", on: "draft" }] },
        { text: "The button shows the next version number. Tap it.", do: [{ ring: "Publish v1.1", on: "button", pad: 5 }, { tap: "Publish v1.1", then: "window", how: "up", on: "Tap" }] },
        { text: "Check the list of changes, and write why, so others understand it.", do: [{ ring: "css:.changes", on: "list", pad: 6 }, { show: "note", on: "write", look: "css:input[placeholder^=Why]" }] },
        { text: "Tap Publish. New sales now follow this version.", do: [{ tap: "Publish", then: "offer", how: "up", on: "Tap" }] },
        { text: "Sales already running stay as they are, unless you update them here.", do: [{ ring: "Cancel", on: "stay", pad: 6 }, { ring: "Update 5 SORs", on: "update", pad: 6 }] },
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
    "help-flow-conditions": {
      number: "27.4",
      title: "How do I stop a sale from leaving a stage too early?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, open the draft with Edit draft, and press the stage.",
        "Press Conditions, then Add.",
        "Pick the Kind. Attachment asks for a file. Self-certified is a tick by a person. Deadline only warns, it never blocks.",
        "Type what is needed in Label. Keep Blocks the way out on, or turn it off to only show it.",
        "Press Save condition, and publish the flow.",
        "A condition stops a sale going forward. It doesn't stop one that is moved back.",
      ],
      lines: [
        { text: "A sale shouldn't move on without the signed bid form. Make that a condition.", do: [{ show: "stage", look: "css:.bid" }] },
        { text: "Tap the stage, then Conditions, then Add.", do: [{ tap: "css:.bid", then: "panel", how: "up", on: "stage" }, { tap: "Conditions", then: "list", on: "Conditions", look: "What a deal owes*" }, { tap: "Add", then: "kinds", on: "Add", look: "Attachment" }] },
        { text: "Pick the kind. Attachment means a file, and Self-certified means somebody ticks it.", do: [{ ring: ["Attachment", "A document has to be*"], on: "Attachment", pad: 8 }, { ring: ["Self-certified", "Somebody confirms it by hand*"], on: "Self-certified", pad: 8 }] },
        { text: "Type what you need as the label.", do: [{ show: "typed", on: "label", look: "css:input[placeholder^=e]" }, { ring: "css:input[placeholder^=e]", on: "label", up: 1, pad: 5 }] },
        { text: "With Blocks the way out on, the sale can't move forward until it's done.", do: [{ show: "blocks", on: "Blocks", look: "Blocks the way out" }, { ring: "Blocks the way out", on: "out", up: 2, pad: 5 }] },
        { text: "Tap Save condition. It counts after you publish.", pause: 1, do: [{ tap: "Save condition", then: "saved", how: "down", on: "Save", look: "Signed bid form" }, { ring: "Signed bid form", on: "counts", up: 3, pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await canvas(open)
        await view(page, "Bid Submitted")
        await mark(node(page, "Bid Submitted"), "bid")
        await shot(page, "stage")
        await stagePanel(page, "Bid Submitted")
        await shot(page, "panel")
        await stagePanel(page, "Bid Submitted", "Conditions")
        await shot(page, "list")
        const aside = panel(page)
        await aside.getByRole("button", { name: "Add", exact: true }).click()
        await aside.getByRole("button", { name: "Attachment" }).click()
        await page.getByText("A document has to be on the record.").waitFor()
        await page.waitForTimeout(400)
        await shot(page, "kinds")
        await page.getByText("A document has to be on the record.").click()
        await aside.getByPlaceholder("e.g. Notice of Award attached").fill("Signed bid form")
        await shot(page, "typed")
        await scrollTo(aside.getByText("Blocks the way out"), 0.4)
        await shot(page, "blocks")
        await aside.getByRole("button", { name: "Save condition" }).click()
        await aside.getByRole("button", { name: "Add", exact: true }).waitFor()
        await page.waitForTimeout(900)
        await shot(page, "saved")
      },
    },
    "help-flow-actions": {
      number: "27.5",
      title: "How do I make a task start by itself at a stage?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, open the draft with Edit draft, and press the stage.",
        "Press Actions, then Add Action, and pick what should start. For example, Individual Task.",
        "Fill in the task as usual. Press + Project Title to put each project's own name in it.",
        "To let a person decide first, turn on Require confirmation before running.",
        "Pick who gets it, press Log Task, and publish the flow.",
        "From then on, each sale that arrives at the stage gets its own task.",
      ],
      lines: [
        { text: "At Delivery, someone has to call the client. Let the ERP give out that task by itself.", do: [{ show: "stage", look: "css:.delivery" }] },
        { text: "Tap the stage, then Actions, then Add Action.", do: [{ tap: "css:.delivery", then: "panel", how: "up", on: "stage" }, { tap: "Actions", then: "list", on: "Actions", look: "Nothing runs here" }, { tap: "Add Action", then: "kinds", on: "Add", look: "Group Task" }] },
        { text: "Pick what should start. It can be a task, a purchase request, or an evaluation.", do: [{ ring: ["Group Task", "One assignee."], on: "task", pad: 8 }, { ring: "Open Purchase Request", on: "purchase", pad: 8 }] },
        { text: "Fill in the task. Tap Project Title, and each sale puts in its own name.", do: [{ show: "form", on: "Fill", how: "up", look: "css:.title" }, { tap: "css:.title", then: "named", on: "Project", look: "css:.title" }] },
        { text: "Say who gets it. If somebody should decide first, turn on this switch.", do: [{ show: "who", on: "who", look: "Assign to" }, { ring: "Require confirmation before running", on: "switch", up: 1, pad: 5 }] },
        { text: "Tap Log Task, and publish. Now it starts when a sale arrives here.", pause: 1, do: [{ tap: "Log Task", then: "saved", how: "down", on: "Log", look: "css:.made" }, { ring: "css:.made", on: "starts", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await canvas(open)
        await view(page, "Delivery")
        await mark(node(page, "Delivery"), "delivery")
        await shot(page, "stage")
        await stagePanel(page, "Delivery")
        await shot(page, "panel")
        await stagePanel(page, "Delivery", "Actions")
        await shot(page, "list")
        await page.getByRole("button", { name: "Add Action" }).click()
        await page.getByText("One assignee.").waitFor()
        await page.waitForTimeout(400)
        await shot(page, "kinds")
        await page.getByText("One assignee.").click()
        await taskForm(page, shot)
        await page.getByRole("button", { name: "Log Task" }).click()
        const row = panel(page).getByRole("button", { name: /Confirm the delivery date/ }).first()
        await row.waitFor()
        await page.waitForTimeout(900)
        await mark(row.locator(".."), "made")
        await shot(page, "saved")
      },
    },
    "help-flow-fields": {
      number: "27.6",
      title: "How do I ask people for a detail at one stage?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, open the draft with Edit draft, and press the stage.",
        "Press Fields, then Add.",
        "Type the name in Label, and a hint in Help text.",
        "Under Source, SOR field fills in something the SOR already has. Custom makes a new box.",
        "For Custom, pick the type, like Text, Number, Date or Choice.",
        "Keep Required to leave on if a sale can't move forward without it. Otherwise, turn it off.",
        "Press Save field, and publish the flow.",
      ],
      lines: [
        { text: "At the Delivery stage, everyone forgets to note who receives the items. Ask for it.", do: [{ show: "stage", look: "css:.delivery" }] },
        { text: "Tap the stage, then Fields, then Add.", do: [{ tap: "css:.delivery", then: "panel", how: "up", on: "stage" }, { tap: "Fields", then: "list", on: "Fields", look: "This Stage asks for nothing" }, { tap: "Add", then: "empty", on: "Add", look: "New field" }] },
        { text: "Type its name, and a short hint.", do: [{ show: "typed", on: "name", look: "New field" }] },
        { text: "Custom makes a new box. SOR field uses a detail that the SOR already has.", do: [{ show: "source", on: "Custom", look: "Source" }, { ring: "Custom", on: "new", pad: 5 }, { ring: "css:.sorfield", on: "SOR", pad: 5 }] },
        { text: "Required to leave is on, so nobody can skip it. Turn it off if it's only nice to know.", do: [{ show: "required", on: "Required", look: "Required to leave" }, { ring: "Required to leave", on: "nobody", up: 2, pad: 5 }] },
        { text: "Tap Save field, and publish. People then see it in the SOR, at this stage.", pause: 1, do: [{ show: "save", on: "Tap", look: "Save field" }, { tap: "Save field", then: "saved", how: "down", on: "field", look: "Received by" }, { ring: "Received by", on: "see", up: 3, pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await canvas(open)
        await view(page, "Delivery")
        await mark(node(page, "Delivery"), "delivery")
        await shot(page, "stage")
        await stagePanel(page, "Delivery")
        await shot(page, "panel")
        await stagePanel(page, "Delivery", "Fields")
        await shot(page, "list")
        const aside = panel(page)
        await aside.getByRole("button", { name: "Add", exact: true }).click()
        await aside.getByText("New field").waitFor()
        await shot(page, "empty")
        await aside.getByPlaceholder("e.g. Award amount").fill("Received by")
        await aside.getByPlaceholder("What should the salesperson enter?").fill("Full name of the person at the site")
        await shot(page, "typed")
        await aside.getByRole("button", { name: "Custom", exact: true }).click()
        await scrollTo(aside.getByText("Source", { exact: true }), 0.25)
        await mark(aside.getByRole("button", { name: "SOR field", exact: true }), "sorfield")
        await shot(page, "source")
        await scrollTo(aside.getByText("Required to leave", { exact: true }), 0.3)
        const needed = aside.getByRole("switch").first()
        if ((await needed.getAttribute("aria-checked")) !== "true") await needed.click()
        await shot(page, "required")
        await scrollTo(aside.getByRole("button", { name: "Save field" }), 0.7)
        await shot(page, "save")
        await aside.getByRole("button", { name: "Save field" }).click()
        await aside.getByRole("button", { name: "Add", exact: true }).waitFor()
        await page.waitForTimeout(900)
        await shot(page, "saved")
      },
    },
    "help-flow-registration-form": {
      number: "27.7",
      title: "How do I change what Sales fills in when they register a sale?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, press Registration form. Each Sale Type has its own.",
        "Press Add field, type the question in Label, and pick the type.",
        "Turn on Required to register if nobody may leave it empty. Then press Save field.",
        "Press a field to see its buttons: the pencil renames it, the eye hides it, and Req makes it required.",
        "Fields marked Core can be renamed or moved, but not hidden.",
        "The form changes right away for everyone. It doesn't wait for Publish.",
      ],
      lines: [
        { text: "Do you need one more answer each time a sale is registered? Change the form.", do: [{ show: "page" }] },
        { text: "Tap Registration form. This is what Sales fills in.", do: [{ tap: "Registration form", then: "form", how: "up", on: "Registration" }] },
        { text: "Tap Add field, and type what you want to ask.", do: [{ tap: "Add field", then: "empty", on: "Add", look: "New field" }, { show: "typed", on: "type" }] },
        { text: "Turn on Required to register if nobody may skip it. Then tap Save field.", do: [{ show: "required", on: "Turn", look: "Required to register" }, { ring: "Required to register", on: "Required", up: 1, pad: 5 }, { tap: "Save field", then: "saved", on: "Save", look: "css:.added" }] },
        { text: "To hide a field, tap it, and then the eye.", do: [{ show: "buttons", on: "hide", look: "css:.eye" }, { ring: "css:.eye", on: "eye", pad: 6 }] },
        { text: "This form changes right away. It doesn't wait for you to publish.", pause: 1, do: [{ wide: true }] },
      ],
      async record({ open, shot }) {
        await fresh({ draft: false })
        const page = await canvas(open)
        await view(page, "Registered")
        await shot(page, "page")
        await page.getByRole("button", { name: "Registration form" }).click()
        const form = inWindow(page)
        await form.getByText("Company").first().waitFor()
        await page.waitForTimeout(700)
        await shot(page, "form")
        await form.getByRole("button", { name: "Add field" }).click()
        await form.getByText("New field").waitFor()
        await scrollTo(form.getByText("New field"), 0.05)
        await shot(page, "empty")
        await form.getByPlaceholder("e.g. Bid Bond Reference").fill("Site address")
        await form.getByPlaceholder("What should the salesperson enter?").last().fill("Where the items go")
        await shot(page, "typed")
        await form.getByRole("switch").first().click()
        await shot(page, "required")
        await form.getByRole("button", { name: "Save field" }).click()
        const added = form.getByText("Site address").last()
        await added.waitFor()
        await page.waitForTimeout(900)
        await scrollTo(added, 0.5)
        await mark(added, "added")
        await shot(page, "saved")
        const eye = form.getByRole("button", { name: "Hide Site address" })
        await eye.evaluate((el) => (el.parentElement.style.opacity = 1)) // as when a finger is on it
        await mark(eye, "eye")
        await shot(page, "buttons")
      },
    },
    "help-flow-access": {
      number: "27.8",
      title: "How do I choose who can open all the sales of one type?",
      level: "everyday",
      action,
      steps: [
        "Do this on a computer. On a phone, the buttons cover a part of this page.",
        "On the Flow Canvas, press Edit draft if the flow is published, then the shield button. If the Versions list is in the way, press its arrow to fold it.",
        "Under Always sees, press Add people. They can open every SOR of this Sale Type.",
        "Under Always edits, add the ones who may change them too. Put them in Always sees as well.",
        "Under Restricted Stages, untick a role to keep it out of one stage, or shut out a group.",
        "It counts as soon as it's saved. It doesn't wait for Publish.",
        "The Deal Team of an SOR always sees it, so you don't need to add them.",
      ],
      lines: [
        { text: "Normally, only the Deal Team and the people a stage calls in can open a sale.", do: [{ show: "page" }] },
        { text: "Should others see every sale of this type? On a computer, tap the shield.", do: [{ show: "bar", on: "computer", how: "side", look: "css:.shield" }, { tap: "css:.shield", then: "access", on: "shield", look: "css:.sees" }] },
        { text: "Under Always sees, add a person, a group, or a whole department.", do: [{ tap: "css:.sees", then: "list", on: "add", look: "css:.admin" }, { show: "added", on: "whole", look: "css:.chip" }, { ring: "css:.chip", on: "department", pad: 6 }] },
        { text: "Always edits lets them change the sale too. Put them in both lists.", do: [{ ring: "css:.edits", on: "edits", pad: 8 }] },
        { text: "Beside it, untick a role to keep it out of one stage.", do: [{ show: "stages", on: "Beside", how: "side", look: "css:.roles" }, { ring: "css:.roles", on: "untick", pad: 6 }] },
        { text: "This counts right away. You don't have to publish it.", pause: 1, do: [{ show: "added", on: "counts", how: "side", look: "css:.chip" }, { ring: "css:.chip", on: "away", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const phone = await canvas(open)
        await view(phone, "Registered")
        await shot(phone, "page")
        const page = await onPc(open)
        await page.getByRole("button", { name: "Hide version history" }).click()
        const shield = page.getByRole("button", { name: "Access settings" })
        const bar = await shield.boundingBox()
        await shot(await cut(page, { x: 1700 - 400, y: 90, width: 390, height: 844 }, { shield }), "bar")
        if (bar.x < 1300) throw new Error("the shield is outside the cut")
        await shield.click()
        const title = page.getByText("Always sees", { exact: true }).first()
        await title.waitFor()
        await page.waitForTimeout(600)
        const left = { x: (await title.boundingBox()).x - 24, y: 150, width: 390, height: 844 }
        const people = page.getByRole("button", { name: "Add people" }).first()
        await shot(await cut(page, left, { sees: people }), "access")
        await people.click()
        const admin = page.getByText("Everyone in ADMIN department")
        await admin.waitFor()
        await shot(await cut(page, left, { admin }), "list")
        await admin.click()
        await page.waitForTimeout(1500)
        await shot(await cut(page, left, { chip: admin.first().locator(".."), edits: page.getByText("Always edits", { exact: true }).locator("..") }), "added")
        const stages = await page.getByText("Restricted Stages", { exact: true }).boundingBox()
        const roles = page.getByText("Deal Owner", { exact: true }).first().locator("xpath=ancestor::li[1]").locator("div.flex-wrap").first()
        await shot(await cut(page, { x: stages.x - 20, y: 150, width: 560, height: 844 }, { roles }), "stages")
      },
    },
    "help-flow-follow-up": {
      number: "27.9",
      title: "How do I remind Sales to follow up at a stage?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, open the draft with Edit draft, and press the stage.",
        "In General, go down to Follow-up Cadence, and turn it on.",
        "Type how many days may pass between follow-ups.",
        "Keep Proof required on if they must attach a file, like a screenshot.",
        "The Deal Owner is reminded. You can add more people under Recipients.",
        "Publish the flow. SORs on the new version follow it.",
        "Logging a follow-up in the SOR starts the days again.",
      ],
      lines: [
        { text: "You sent a bid, and then nobody asked the client about it. Set a reminder.", do: [{ show: "stage", look: "css:.bid" }] },
        { text: "Open the stage, and go down to Follow-up Cadence. Turn it on.", do: [{ tap: "css:.bid", then: "panel", how: "up", on: "Open" }, { show: "off", on: "down", look: "Follow-up Cadence" }, { show: "on", on: "Turn", look: "Follow-up Cadence" }] },
        { text: "Type how many days may pass. This one reminds them every three days.", do: [{ show: "days", on: "Type" }, { ring: "Every", on: "days", up: 1, pad: 6 }] },
        { text: "Proof required means they attach a file each time, like a screenshot.", do: [{ ring: "Proof required", on: "Proof", up: 1, pad: 6 }] },
        { text: "The Deal Owner gets the reminder. You can add other people, too.", do: [{ ring: "Recipients", on: "Owner", up: 1, pad: 6 }] },
        { text: "Now publish the flow. The days start again each time someone logs a follow-up.", pause: 1, do: [{ show: "end", on: "publish", how: "down", look: "Publish v1.1" }, { ring: "Publish v1.1", on: "flow", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await canvas(open)
        await view(page, "Bid Submitted")
        await mark(node(page, "Bid Submitted"), "bid")
        await shot(page, "stage")
        await stagePanel(page, "Bid Submitted")
        await shot(page, "panel")
        const box = panel(page).locator("section").filter({ hasText: "Follow-up Cadence" }).last()
        await scrollTo(box, 0.3)
        await shot(page, "off")
        await box.getByRole("switch").first().click()
        await box.getByText("Proof required").waitFor()
        await page.waitForTimeout(900)
        await scrollTo(box, 0.25)
        await shot(page, "on")
        await box.locator("input[type=number]").fill("3")
        await box.locator("input[type=number]").blur()
        await page.waitForTimeout(900)
        await shot(page, "days")
        await closePanel(page)
        await shot(page, "end")
      },
    },
    "help-flow-view-as": {
      number: "27.10",
      title: "How do I check what one person would see in a flow?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, press the eye button, View as.",
        "Pick a person, a group, or a role such as Deal Owner.",
        "Stages where they have no access turn gray. Stages that call them in get a yellow edge.",
        "Each stage also says it in words at the bottom.",
        "It checks only the rules of the flow. On one SOR, the person can still be in the Deal Team.",
        "Press Clear to see the flow as usual. View as changes nothing.",
      ],
      lines: [
        { text: "Can Ben see this sale at every stage? You can check it before you publish.", do: [{ show: "page" }] },
        { text: "Tap the eye, and pick a person, a group, or a role.", do: [{ tap: "css:.eye", then: "empty", on: "eye", look: "View as" }, { tap: "Pick a role, group, or person", then: "list", on: "pick", look: "View as" }] },
        { text: "Gray stages are closed to Ben.", do: [{ show: "gray", on: "Gray", look: "css:.bid" }, { ring: "No access for Ben Demo", on: "closed", pad: 6 }] },
        { text: "The yellow edge means this stage calls Ben in, because Ben has a task there.", do: [{ show: "called", on: "yellow", look: "css:.won" }, { ring: "css:.won", on: "calls", pad: 6 }] },
        { text: "It only looks at the flow. Ben may still be in the Deal Team of one sale.", do: [] },
        { text: "Tap the eye again, then Clear, to see everything as usual.", pause: 1, do: [{ tap: "css:.eye", then: "chosen", on: "eye", look: "View as" }, { tap: "Clear", then: "clear", on: "Clear" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await canvas(open)
        const eye = page.getByRole("button", { name: "View as", exact: true })
        await mark(eye, "eye")
        await view(page, "Registered", { x: 24, size: 0.42 })
        await shot(page, "page")
        await eye.click()
        await page.getByText("Pick a role, group, or person").waitFor()
        await page.waitForTimeout(400)
        await shot(page, "empty")
        await page.getByText("Pick a role, group, or person").click()
        await page.getByPlaceholder(/Search people/).fill("Ben")
        await page.waitForTimeout(500)
        await shot(page, "list")
        await page.getByText("Ben Demo", { exact: true }).last().click()
        await page.waitForTimeout(600)
        await page.mouse.click(60, 740)
        await page.waitForTimeout(500)
        await view(page, "Bid Submitted")
        await mark(node(page, "Bid Submitted"), "bid")
        await eye.evaluate((el) => el.classList.add("eye"))
        await shot(page, "gray")
        await view(page, "Awarded")
        await mark(node(page, "Awarded"), "won")
        await shot(page, "called")
        await eye.click()
        await page.getByRole("button", { name: "Clear", exact: true }).waitFor()
        await page.waitForTimeout(400)
        await shot(page, "chosen")
        await page.getByRole("button", { name: "Clear", exact: true }).click()
        await page.mouse.click(60, 740)
        await page.waitForTimeout(500)
        await shot(page, "clear")
      },
    },
    "help-flow-compare": {
      number: "27.11",
      title: "What did I change in this flow since the live version?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, press the orange label with the version and the number of changes. Use a computer, because a phone cuts off part of the list.",
        "Added is new in your draft. Removed is gone from it. Changed is still there, but different.",
        "Press Publish to see the same list once more before it counts.",
        "The Versions list on the left can also compare your draft with an older version.",
      ],
      lines: [
        { text: "You worked on a flow last week. What did you change since the live version?", do: [{ show: "page" }] },
        { text: "On a computer, tap the orange label. It already counts the changes for you.", do: [{ show: "label", on: "computer", how: "side", look: "css:.label" }, { tap: "css:.label", then: "list", on: "orange", look: "css:.list" }] },
        { text: "Added means it's new in your draft.", do: [{ ring: "css:.added", on: "new", pad: 5 }] },
        { text: "Removed means it won't be there once you publish.", do: [{ ring: "css:.removed", on: "Removed", pad: 5 }] },
        { text: "Under Versions, on the left, you can compare your draft with an older version, too.", pause: 1, do: [{ show: "versions", on: "Versions", how: "side", look: "css:.compare" }, { ring: "css:.compare", on: "compare", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh({ versions: ["Bid papers come before the bid"] })
        await siteVisit()
        await change(async ({ c, stage }) => c.query("delete from flow_edges where from_stage_id = $1 and to_stage_id = $2", [await stage("Registered"), await stage("Lost")]))
        const page = await canvas(open)
        await view(page, "Registered", { x: 24, size: 0.42 })
        await shot(page, "page")
        const pc = await onPc(open)
        const label = pc.getByText(/^Client Project · v1.2/)
        const bar = { x: (await label.boundingBox()).x - 24, y: 90, width: 390, height: 844 }
        await shot(await cut(pc, bar, { label }), "label")
        await label.click()
        const title = pc.getByText("Unpublished changes")
        await title.waitFor()
        await pc.waitForTimeout(400)
        const listBar = { ...bar, x: (await title.boundingBox()).x - 24 }
        await shot(await cut(pc, listBar, { list: title, added: pc.getByText("Added: Site Visit", { exact: true }), removed: pc.getByText(/^Removed: Registered/) }), "list")
        await pc.keyboard.press("Escape")
        await shot(await cut(pc, RAIL, { compare: pc.getByRole("button", { name: "Compare v1.0 with draft" }) }), "versions")
      },
    },
    "help-flow-copy": {
      number: "27.12",
      title: "Can I copy a flow instead of building it again?",
      level: "everyday",
      action,
      steps: [
        "On the Flow Canvas, press the copy button, Duplicate flow.",
        "Press the flow's name at the top, and pick the new one. Its name ends in (copy).",
        "Press the pencil to rename it, change what you need, and publish it.",
        "The copy has the stages, moves, conditions and actions. Set the fields, the registration form, the follow-up reminders and the access again.",
        "The arrow down saves a flow as a file. The arrow up makes a new flow from that file.",
        "SORs are never copied.",
      ],
      lines: [
        { text: "You need a flow that's almost the same as this one. Don't build it again.", do: [{ show: "page" }] },
        { text: "Tap the copy button. You get a new Sale Type.", do: [{ tap: "css:.copy", on: "copy" }] },
        { text: "Tap the name on top, and pick the copy.", do: [{ tap: "css:.name", then: "names", on: "name", look: "Client Project (copy)" }, { tap: "Client Project (copy)", then: "copy", on: "pick" }] },
        { text: "The stages, conditions, and actions are there. The fields, the forms, and the access are not.", do: [{ look: "css:.reg", on: "stages" }, { ring: "Registration form", on: "forms", pad: 5 }, { ring: "css:.shield", on: "access", pad: 5 }] },
        { text: "Set those again, and publish. Only then can Sales use it.", do: [{ ring: "Publish v1.0", on: "publish", pad: 5 }] },
        { text: "The arrow down saves a flow as a file. The arrow up makes a new flow from it.", pause: 1, do: [{ ring: "css:.down", on: "down", pad: 5 }, { ring: "css:.up", on: "up", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh({ draft: false })
        const page = await canvas(open)
        const names = async () => {
          await named(page, "Duplicate flow", "copy")
          await named(page, "Export flow", "down")
          await named(page, "Access settings", "shield")
          await mark(page.getByLabel("Import flow").first(), "up")
          await mark(page.getByRole("button", { name: /^Client Project/ }).first(), "name")
        }
        await names()
        await view(page, "Registered", { x: 24, size: 0.42 })
        await shot(page, "page")
        await page.getByRole("button", { name: "Duplicate flow" }).click()
        await page.getByText("Flow duplicated as a new draft.").waitFor({ timeout: 30000 })
        await page.getByRole("button", { name: /^Client Project/ }).first().click()
        await page.getByText("Client Project (copy)", { exact: true }).waitFor()
        await page.waitForTimeout(400)
        await shot(page, "names")
        await page.getByText("Client Project (copy)", { exact: true }).click()
        await page.getByText("never published").waitFor()
        await page.waitForTimeout(1200)
        await view(page, "Registered", { x: 24, size: 0.42 })
        await names()
        await mark(node(page, "Registered"), "reg")
        await shot(page, "copy")
      },
    },
    "help-flow-running-sales": {
      number: "27.13",
      title: "What happens to running sales when I publish a new version?",
      level: "tricky",
      action,
      steps: [
        "Nothing at first. A running SOR stays on the version it started with. Only new SORs start on the new version.",
        "Right after you publish, a window offers to update the running ones.",
        "Press Update all SORs, Update only the ones I pick, or Update all except the ones I pick.",
        "Tick the SORs, then press the red Update button. Keep the page open until it finishes.",
        "To update one later, someone in its Deal Team opens the SOR and presses Update to the new version.",
        "An SOR can't be updated while the new version doesn't have its stage.",
      ],
      lines: [
        { text: "You publish a flow while five sales are running on it. Do they change?", do: [{ show: "draft" }] },
        { text: "No. New sales start on the new version. Running sales stay on theirs.", do: [{ rows: [["New sales", "They start on the new version"], ["Running sales", "They stay on their version until you update them"]], on: "New", says: ["New", "Running"] }] },
        { text: "Right after you publish, the ERP offers to update them.", do: [{ show: "offer", on: "offers", how: "up", look: "Update 5 SORs on*" }] },
        { text: "You can update all of them, or tick only the ones you want.", do: [{ tap: "Update only the ones I pick", then: "pick", on: "only", look: "css:.deals" }, { show: "picked", on: "want" }] },
        { text: "Then tap Update, and wait until it says it's done.", do: [{ tap: "Update 2 SORs", then: "result", on: "Update", look: "SORs updated" }] },
        { text: "Want to update another one later? Open that sale, and tap Update there.", pause: 1, do: [{ show: "later", on: "Open", how: "side", look: "css:.newer" }, { ring: "css:.newer", on: "Update", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await siteVisit()
        const page = await canvas(open)
        await view(page, "Registered", { x: 24, size: 0.42 })
        await shot(page, "draft")
        await publish(page)
        await page.getByText("Update all SORs", { exact: true }).waitFor()
        await page.waitForTimeout(800)
        await shot(page, "offer")
        const box = inWindow(page)
        await box.getByText("Update only the ones I pick").click()
        await box.getByText(/Sample Harbor/).waitFor()
        await mark(box.getByText(/Sample Harbor/).locator("xpath=ancestor::ul[1]"), "deals")
        await shot(page, "pick")
        for (const client of ["Sample Harbor", "Sample Resort"]) await box.getByRole("checkbox", { name: new RegExp(client) }).click()
        await shot(page, "picked")
        await box.getByRole("button", { name: "Update 2 SORs" }).click()
        await page.getByText("2 updated successfully.").waitFor()
        await page.waitForTimeout(700)
        await shot(page, "result")
        const sor = await openSor(open, "ivy", deals.clinic)
        const update = sor.getByRole("button", { name: "Update to v1.1" }).first()
        await update.waitFor()
        await mark(update, "newer")
        await scrollTo(update, 0.4)
        await hideAmounts(sor)
        await shot(sor, "later")
      },
    },
    "help-flow-version-number": {
      number: "27.14",
      title: "Why did the version jump from 1.4 to 2.0?",
      level: "tricky",
      action,
      steps: [
        "Small changes, like adding a stage, a move or a condition, raise the last number: 1.4 becomes 1.5.",
        "Two changes raise the first number: a stage was deleted, or another stage is now the win. 1.4 becomes 2.0.",
        "The Publish button shows the next number before you publish.",
        "After a jump, look well at the window that offers to update running SORs. It warns you when the win has moved.",
      ],
      lines: [
        { text: "Your flow was at version 1.4. So why is the next one 2.0?", do: [{ show: "big" }, { ring: "Publish v2.0", on: "next", pad: 5 }] },
        { text: "Usually only the last number goes up. Add a stage, and it's 1.5.", do: [{ show: "small", on: "Add", look: "Publish v1.5" }, { ring: "Publish v1.5", on: "1.5", pad: 5 }] },
        { text: "But two changes are big. One is deleting a stage.", do: [{ show: "stage", on: "deleting", how: "up", look: "css:.role" }, { ring: "Delete Stage", on: "stage", pad: 5 }] },
        { text: "The other is moving the win to another stage, like here.", do: [{ ring: "Deals are won here", on: "win", pad: 5 }] },
        { text: "Then the first number goes up, and the second starts at zero again.", do: [{ show: "big", on: "first", how: "down", look: "Publish v2.0" }, { ring: "Publish v2.0", on: "zero", pad: 5 }] },
        { text: "Read the window after you publish. An updated sale may count as won at another stage.", pause: 1, do: [{ show: "offer", on: "window", how: "up", look: "css:.words" }, { ring: "css:.words", on: "won", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh({ versions: ["Bid papers come before the bid", "Purchasing is told at Awarded", "New colors", "Shorter names"] })
        await siteVisit()
        const page = await canvas(open)
        await view(page, "Registered", { x: 24, size: 0.42 })
        await page.getByRole("button", { name: "Publish v1.5" }).waitFor()
        await shot(page, "small")
        await stagePanel(page, "Delivery")
        await panel(page).getByRole("button", { name: "Make it the win" }).click()
        await panel(page).getByText("Deals are won here").waitFor()
        await page.waitForTimeout(900)
        await mark(panel(page).getByText("Role in the flow").locator(".."), "role")
        await shot(page, "stage")
        await closePanel(page)
        await view(page, "Awarded", { x: 24, size: 0.42 })
        await page.getByRole("button", { name: "Publish v2.0" }).waitFor()
        await shot(page, "big")
        await publish(page)
        await page.getByText("Update all SORs", { exact: true }).waitFor()
        await page.waitForTimeout(800)
        await mark(inWindow(page).getByText(/The Won Stage is different/), "words")
        await shot(page, "offer")
      },
    },
    "help-flow-won-lost": {
      number: "27.15",
      title: "Why can't I publish, or mark a sale as lost?",
      level: "tricky",
      action,
      steps: [
        "Look at the lines under the gray Publish button. They say what is missing.",
        "This flow has no Won Stage: press the stage where a deal is won, then Make it the win.",
        "Cannot be reached: draw a move to that stage.",
        "This flow has no Lost Stage is only a warning. You can publish, but Mark as Lost won't work.",
        "To fix it, press the stage for lost sales, then Make it terminal. Under Deals here end as, press Won, then Lost, so it's saved.",
        "Publish, and update the running SORs. Mark as Lost works on the new version.",
      ],
      lines: [
        { text: "Is the Publish button gray? The lines below it tell you why.", do: [{ show: "gray" }, { ring: "Publish v*", on: "gray", pad: 5 }] },
        { text: "Here, the flow has no Won Stage. That's where a sale counts as won.", do: [{ ring: "css:.blocker", on: "no", pad: 6 }] },
        { text: "Open that stage, and tap Make it the win.", do: [{ show: "won", on: "Open", how: "up", look: "css:.role" }, { tap: "Make it the win", then: "win", on: "win" }] },
        { text: "This label warns you that there's no Lost Stage. Without one, Mark as Lost doesn't work.", do: [{ show: "warning", on: "label", how: "down", look: "css:.nolost" }, { ring: "css:.nolost", on: "warns", pad: 6 }] },
        { text: "Open the stage for lost sales, and tap Make it terminal. Then tap Won, and Lost.", do: [{ show: "lost", on: "Open", how: "up", look: "css:.role" }, { tap: "Make it terminal", then: "terminal", on: "terminal", look: "Deals here end as" }, { tap: "css:.endwon", then: "aswon", on: "Won" }, { tap: "css:.endlost", then: "aslost", on: "Lost" }] },
        { text: "The label is gone, and you can publish.", pause: 1, do: [{ show: "ready", on: "gone", how: "down", look: "Publish v*" }, { ring: "Publish v*", on: "publish", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        await siteVisit()
        await change(async ({ c }) => {
          await c.query("update sales_flows set won_stage_id = null")
          await c.query("update flow_stages set is_terminal = false, terminal_outcome = null where name = 'Lost'")
        })
        const page = await canvas(open)
        await view(page, "Awarded", { x: 24, y: 610, size: 0.42 })
        const role = () => mark(panel(page).getByText("Role in the flow").locator(".."), "role")
        const label = () => mark(page.getByText("This flow has no Lost Stage.").first(), "nolost")
        await mark(page.getByText(/This flow has no Won Stage/).first(), "blocker")
        await label()
        await shot(page, "gray")
        await stagePanel(page, "Awarded")
        await role()
        await shot(page, "won")
        await panel(page).getByRole("button", { name: "Make it the win" }).click()
        await panel(page).getByText("Deals are won here").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "win")
        await closePanel(page)
        await label()
        await shot(page, "warning")
        await stagePanel(page, "Lost")
        await role()
        await shot(page, "lost")
        await panel(page).getByRole("button", { name: "Make it terminal" }).click()
        await panel(page).getByText("Deals here end as").waitFor()
        await page.waitForTimeout(900)
        const ends = async () => {
          await mark(panel(page).locator("button[aria-pressed]", { hasText: /^Won$/ }), "endwon")
          await mark(panel(page).locator("button[aria-pressed]", { hasText: /^Lost$/ }), "endlost")
        }
        await ends()
        await shot(page, "terminal")
        for (const [name, screen] of [["Won", "aswon"], ["Lost", "aslost"]]) {
          await panel(page).locator("button[aria-pressed]", { hasText: new RegExp(`^${name}$`) }).click()
          await page.waitForTimeout(1300)
          await ends()
          await shot(page, screen)
        }
        await closePanel(page)
        await page.getByText("This flow has no Lost Stage.").first().waitFor({ state: "detached" })
        await shot(page, "ready")
      },
    },
    "help-flow-delete-stage": {
      number: "27.16",
      title: "Why can't I delete this stage?",
      level: "tricky",
      action,
      steps: [
        "The ERP refuses to delete a stage while SORs are at it. It says that something else still depends on this.",
        "In SORS, find the ones at that stage, and move them to another stage first.",
        "Then press the stage on the Flow Canvas, press Delete Stage, and confirm.",
        "Its arrows go too. Join the stages on both sides again, or you can't publish.",
        "After a refused delete, check the stage's arrows. If they are gone, add them again under Deals can move to.",
        "The stage where deals are won can't be deleted. Make another stage the win first.",
        "Deleting a stage makes the next version a big one, like 2.0.",
      ],
      lines: [
        { text: "You want to delete a stage, but the ERP says no.", do: [{ show: "panel" }, { tap: "Delete Stage", then: "sure", how: "up", on: "delete" }, { tap: "css:.sure", then: "refused", how: "down", on: "no" }] },
        { text: "It says that something still depends on it. That's a sale that is at this stage right now.", do: [{ ring: "Something else still depends*", on: "something", pad: 8 }] },
        { text: "Look in SORS for the ones at Bid Submitted, and move them to another stage.", do: [{ show: "sors", on: "Look", how: "side", look: "first:Sample Clinic" }, { ring: ["first:Sample Clinic", "first:Bid Submitted"], on: "ones", pad: 8 }] },
        { text: "Now delete the stage again. This time it's gone.", do: [{ show: "again", on: "delete", how: "side", look: "Delete Stage" }, { show: "gone", on: "gone", how: "down", look: "css:.blockers" }] },
        { text: "Its arrows are gone, too. Join the other stages again, or you can't publish.", pause: 1, do: [{ ring: "css:.blockers", on: "arrows", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await canvas(open)
        await view(page, "Bid Submitted", { x: 24, y: 640, size: 0.42 })
        const remove = async () => {
          await stagePanel(page, "Bid Submitted")
          await shot(page, (await page.locator("[data-second]").count()) ? "again" : "panel")
          await panel(page).getByRole("button", { name: "Delete Stage" }).click()
          await page.waitForTimeout(600)
          const sure = inWindow(page).getByRole("button", { name: "Delete Stage" })
          await mark(sure, "sure")
          return sure
        }
        let sure = await remove()
        await shot(page, "sure")
        await sure.click()
        await page.getByText(/Something else still depends/).waitFor()
        await withNotice(page)
        await shot(page, "refused")
        const list = await open("ivy", "/sors?employee=ALL", "Sample Clinic")
        await list.waitForTimeout(1200)
        await scrollTo(list.getByText("Sample Clinic").first(), 0.45)
        await hideAmounts(list)
        await shot(list, "sors")
        await db(async (c) => {
          await c.query("set session_replication_role = replica")
          await c.query("update sales_opportunities set flow_stage_id = (select id from flow_stages where name = 'S0 Evaluation') where client_name = 'Sample Clinic'")
        })
        await page.waitForTimeout(6000)
        await page.evaluate(() => document.body.setAttribute("data-second", ""))
        sure = await remove()
        await sure.click()
        await node(page, "Bid Submitted").waitFor({ state: "detached" })
        await page.waitForTimeout(6000)
        await mark(page.getByText(/cannot be reached from/).first().locator(".."), "blockers")
        await shot(page, "gone")
      },
    },
    "help-flow-go-back": {
      number: "27.17",
      title: "How do I go back to an earlier version of a flow?",
      level: "tricky",
      action,
      steps: [
        "Do this on a computer. On a phone, the list of versions isn't within reach.",
        "On the Flow Canvas, press Edit draft if the flow is published.",
        "In Versions, on the left, press the version you want. It opens for reading only.",
        "Press Revert to this version, then Revert. Your draft becomes a copy of it, and your unpublished changes are gone.",
        "Press Publish. It gets a new number, and no version is lost.",
        "The ERP refuses if the older version doesn't have a stage where SORs are now. Move those first.",
      ],
      lines: [
        { text: "Did a change turn out wrong? You can bring back an earlier version, on a computer.", do: [{ show: "list" }, { ring: "css:.versions", on: "earlier", pad: 4 }] },
        { text: "In Versions, pick the one that worked. It opens, but nothing changes yet.", do: [{ tap: "css:.older", then: "reading", on: "worked", look: "css:.banner" }] },
        { text: "Tap Revert to this version, and then Revert.", do: [{ tap: "css:.revert", then: "sure", on: "Revert", look: "css:.window" }, { tap: "css:.yes", then: "back", on: "then", look: "css:.chip" }] },
        { text: "Your draft is now a copy of it. Changes that you didn't publish are gone.", do: [{ ring: "css:.chip", on: "draft", pad: 6 }] },
        { text: "Publish it. It gets a new number, and every older version stays in the list.", pause: 1, do: [{ show: "published", on: "number", look: "css:.newest" }, { ring: "css:.newest", on: "list", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await fresh({ versions: ["Bid papers come before the bid"] })
        await siteVisit()
        await db(async (c) => {
          const { ivy } = await people(c)
          await c.query(`insert into flow_snapshots (flow_id, version, version_minor, created_by, note, created_at, snapshot_data) select f.id, 1, 2, $1, 'Site visit before the price', $2, ${PICTURE} from sales_flows f`, [ivy, at(-3, 10)])
        })
        const pc = await onPc(open)
        const versions = pc.getByText("Versions", { exact: true }).locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]")
        const row = (words) => pc.getByText(words).first().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]")
        await shot(await cut(pc, RAIL, { versions, older: row("“Bid papers come before the bid”") }), "list")
        await pc.getByText("“Bid papers come before the bid”").click()
        const revert = pc.getByRole("button", { name: "Revert to this version" })
        await revert.waitFor()
        await pc.waitForTimeout(900)
        const banner = revert.locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]")
        const around = async (target, width) => {
          const box = await target.boundingBox()
          return { x: box.x + box.width / 2 - width / 2, y: 105, width, height: 890 }
        }
        await shot(await cut(pc, await around(banner, 620), { banner, revert }), "reading")
        await revert.click()
        const window = inWindow(pc)
        await window.getByText(/replaces your working draft/).waitFor()
        await pc.waitForTimeout(500)
        await shot(await cut(pc, await around(window, 560), { window, yes: window.getByRole("button", { name: "Revert", exact: true }) }), "sure")
        await window.getByRole("button", { name: "Revert", exact: true }).click()
        await revert.waitFor({ state: "detached" })
        await pc.getByText(/3 changes since v1\.2/).waitFor({ timeout: 40000 })
        await pc.waitForTimeout(6000)
        await shot(await cut(pc, RAIL, { chip: row("Editing") }), "back")
        await publish(pc)
        await pc.getByText("Update all SORs", { exact: true }).waitFor()
        await inWindow(pc).getByRole("button", { name: "Cancel" }).click()
        await pc.waitForTimeout(7000)
        await shot(await cut(pc, RAIL, { newest: row(/^v2\.0$/) }), "published")
      },
    },
  }),
}
