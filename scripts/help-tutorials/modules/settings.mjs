import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, menu, saved, scrollTo, withNotice } from "../screen.mjs"
import { activities, at, db, people, rpc, seed } from "../seed.mjs"
import { hideAmounts } from "./ipas.mjs"

const ACCESS = { label: "Open Access", to: "/settings?tab=access" }
const APPROVERS = { label: "Open Approvers", to: "/settings?tab=approvers" }

const ACCESS_TABLES = ["access_groups", "access_group_rights", "access_group_members", "access_log", "access_last_synced"]
const LISTS = ["ipas_signer_lists", "costing_signer_lists"]
const QUOTED = (name) => `"${name}"`

/** Runs `work`, then gives these tables back the rows they had, also when it fails. Shared settings stay as they were. */
export async function keeping(tables, work) {
  const kept = await db(async (client) => {
    const rows = {}
    for (const table of tables) rows[table] = (await client.query(`select to_jsonb(t) as row from public.${table} t`)).rows.map((r) => r.row)
    return rows
  })
  try {
    return await work()
  } finally {
    await db(async (client) => {
      await client.query("begin")
      await client.query("set local session_replication_role = replica")
      for (const table of [...tables].reverse()) await client.query(`delete from public.${table}`)
      for (const table of tables) {
        const { rows } = await client.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position", [table])
        const columns = rows.map((r) => QUOTED(r.column_name)).join(", ")
        await client.query(`insert into public.${table} (${columns}) overriding system value select ${columns} from jsonb_populate_recordset(null::public.${table}, $1)`, [JSON.stringify(kept[table])])
      }
      await client.query("commit")
    })
  }
}
/** What was just written, at an hour people work: a recording made at night must not say so. */
const inOfficeHours = (table, column, hour = 10) =>
  db(async (client) => {
    await client.query("set session_replication_role = replica")
    await client.query(`update public.${table} set ${column} = $1 where ${column} > now() - interval '10 minutes'`, [at(-1, hour)])
  })

/** One section of Settings, reached as people do: from the list at the top. Keeps "home" and "menu" on the way. */
const section = async (open, shot, who, name, ready) => {
  const page = await open(who, "/settings", "App preferences")
  const list = page.locator("main [role=combobox]").first()
  await list.evaluate((el) => el.classList.add("sections"))
  await shot(page, "home")
  await list.click()
  await page.waitForTimeout(500)
  await shot(page, "menu")
  await page.getByRole("option", { name }).click()
  await page.getByText(ready).first().waitFor()
  await page.waitForTimeout(1200)
  return page
}
/** The first line's moves for `section`. */
const reach = (name, then, words = ["Settings", "list"]) => [
  { show: "home" },
  { tap: "css:.sections", then: "menu", on: words[0], look: name },
  { tap: name, then, on: words[1] },
]
const card = (page, testid) => page.locator(`[data-testid="${testid}"]`)
const mark = (target, name) => target.evaluate((el, n) => el.classList.add(n), name)
/** Picks one of the made-up people in the open search box. */
const choose = async (page, name) => {
  await page.getByText(name, { exact: true }).last().click()
  await page.waitForTimeout(1500)
}
/** The page of one person in Access. */
const person = async (page, name) => {
  await page.getByText(/Choose a(nother)? person/).last().click()
  await page.waitForTimeout(600)
  await choose(page, name)
}

const RECORD_TABLES = ["yearly_record_runs", "yearly_record_files", "yearly_record_pdf_forms", "yearly_record_events"]
const YEAR = Number(at(0).slice(0, 4))
const noRecords = () =>
  db(async (client) => {
    await client.query("set session_replication_role = replica")
    for (const table of RECORD_TABLES) await client.query(`delete from public.${table}`)
  })
/** How many rows each made-up Excel file has. */
const ROWS = [18, 9, 31, 14, 22, 27, 240, 12, 46, 88]
/** The first `n` Excel files of the record that is being made are ready. */
const excelDone = (n) =>
  db((client) =>
    client.query(
      `update public.yearly_record_files f set status = 'done', row_counts = jsonb_build_object(f.name, ($2::int[])[f.position])
         from public.yearly_record_runs r where r.id = f.run_id and r.status = 'running' and f.position <= $1`,
      [n, ROWS],
    ),
  )
/** The PDFs are made too, `days` from today at an office hour, and the record is the current one. */
const finishRecord = (days = 0) =>
  db(async (client) => {
    const run = (await client.query("select id, year, started_by from public.yearly_record_runs where status = 'running'")).rows[0]
    for (const [i, [name, made]] of [["IPAS", 22], ["S0 Evaluations", 9], ["Transmittals", 27], ["Leave", 38]].entries())
      await client.query("insert into public.yearly_record_files (run_id, module, name, position, status, row_counts) values ($1, $2, $3, $4, 'done', $5)", [run.id, `pdf_${i + 1}`, `${name} PDFs`, (i + 1) * 1000 + 1, JSON.stringify({ PDFs: made })])
    const when = at(days, 11)
    await client.query("update public.yearly_record_runs set status = 'current', stage = 'pdfs', started_at = $2, finished_at = $2 where id = $1", [run.id, when])
    await client.query("insert into public.yearly_record_events (run_id, year, actor_id, action, detail) values ($1, $2, $3, 'finished', $4)", [run.id, run.year, run.started_by, `The ${run.year} record is ready.`])
    await client.query("update public.yearly_record_events set created_at = $2::timestamptz + (created_at - now()) where run_id = $1", [run.id, when])
  })

export default {
  seed,
  tutorials: {
    "help-access-of-one-person": {
      number: "26.1",
      title: "How do I see everything one person can open?",
      level: "basic",
      action: ACCESS,
      steps: [
        "Only HR and Super Admins see this. Open Settings, and pick Access from the list at the top. On a PC, the list is at the left.",
        "In By person, press Choose a person, and pick a name.",
        "The switches that are on are the Access Groups they're in.",
        "What they can open lists everything those groups give, and which group gives it.",
        "Sign-off lists shows what they can approve. Below it are the last 50 changes made to their access.",
      ],
      lines: [
        { text: "For HR and Super Admins. What can Dan open in the ERP? Go to Settings, and pick Access from the list.", do: reach("Access*", "access") },
        { text: "Choose a person, and pick the name.", do: [{ tap: "Choose a person", then: "names", on: "Choose", look: "Dan Demo" }, { tap: "Dan Demo", then: "dan", on: "pick", look: "Dan Demo's*" }] },
        { text: "The switches that are on are the groups Dan is in.", do: [{ show: "groups", on: "on", look: "css:.in-group" }, { ring: "css:.in-group", on: "groups", pad: 4 }] },
        { text: "This list says what Dan can open, and which group gives it.", do: [{ show: "rights", on: "list", look: "What they can open" }, { ring: "Full access · from Purchasing", on: "group", pad: 6 }] },
        { text: "Below that is what Dan can approve, and who changed Dan's access.", pause: 1, do: [{ show: "signoff", on: "approve", look: "Sign-off lists" }, { show: "changes", on: "changed", look: "Their access history" }] },
      ],
      async record({ open, shot }) {
        const page = await section(open, shot, "ivy", /^Access/, "Pick someone")
        await shot(page, "access")
        await page.getByText("Choose a person").click()
        await page.waitForTimeout(600)
        await shot(page, "names")
        await choose(page, "Dan Demo")
        await shot(page, "dan")
        await mark(card(page, "access-group-purchasing"), "in-group")
        await scrollTo(card(page, "access-group-purchasing"), 0.35)
        await shot(page, "groups")
        await scrollTo(card(page, "access-rights"), 0.2)
        await shot(page, "rights")
        await scrollTo(card(page, "access-signoff-lists"), 0.15)
        await shot(page, "signoff")
        await scrollTo(card(page, "access-history"), 0.3)
        await shot(page, "changes")
      },
    },
    "help-give-access": {
      number: "26.2",
      title: "How do I give someone access, or take it away?",
      level: "basic",
      action: ACCESS,
      steps: [
        "Open Settings, then Access, and choose the person. HR and Super Admins can do this.",
        "Turn on the switch of the group you want to give. It's saved right away.",
        "Check What they can open below the switches.",
        "To take access away, turn the switch off.",
        "For many people at once, press By group, choose the group, and press Add person.",
        "A lock beside a group means you can't give or take that one. Hover over it on a PC to read why.",
      ],
      lines: [
        { text: "Ben needs to help with Logistics. In Settings, open Access.", do: reach("Access*", "access", ["Settings", "Access"]) },
        { text: "Choose Ben. Every switch here is one Access Group.", do: [{ tap: "Choose a person", then: "names", on: "Choose", look: "Ben Demo" }, { tap: "Ben Demo", then: "ben", on: "Ben", look: "css:.first-group" }] },
        { text: "Turn on Logistics. It's saved right away.", do: [{ show: "off", on: "Turn", look: "css:.logistics" }, { tap: "css:.logistics [role=switch]", then: "on", on: "Logistics", look: "css:.logistics" }] },
        { text: "Look below to check what Ben can open now.", do: [{ show: "rights", on: "check", look: "What they can open" }, { ring: "Full access · from Logistics", on: "open", pad: 6 }] },
        { text: "To take it away, turn the same switch off.", do: [{ show: "on", on: "take", look: "css:.logistics" }, { tap: "css:.logistics [role=switch]", then: "off", on: "off", look: "css:.logistics" }] },
        { text: "For many people at once, tap By group, choose the group, and add them there.", pause: 1, do: [{ show: "bygroup", on: "By", look: "By group" }, { show: "people", on: "add", look: "People in it" }, { ring: "Add person", on: "them", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await keeping(ACCESS_TABLES, async () => {
          const page = await section(open, shot, "ivy", /^Access/, "Pick someone")
          await shot(page, "access")
          await page.getByText("Choose a person").click()
          await page.waitForTimeout(600)
          await shot(page, "names")
          await choose(page, "Ben Demo")
          await mark(card(page, "access-group-hr"), "first-group")
          await shot(page, "ben")
          const logistics = card(page, "access-group-logistics")
          await mark(logistics, "logistics")
          await scrollTo(logistics, 0.45)
          await shot(page, "off")
          await logistics.getByRole("switch").click()
          await saved(page, "Access saved.")
          await mark(logistics, "logistics")
          await shot(page, "on")
          await scrollTo(card(page, "access-rights"), 0.25)
          await shot(page, "rights")
          const id = await db(people)
          const group = await db(async (client) => (await client.query("select id from public.access_groups where key = 'logistics'")).rows[0].id)
          await rpc("ivy", "access_remove_member", { p_employee: id.ben, p_group: group })
          for (const who of ["dan", "leo"]) await rpc("ivy", "access_add_member", { p_employee: id[who], p_group: group })
          await page.reload()
          await page.getByText("By group", { exact: true }).click()
          await page.waitForTimeout(900)
          await scrollTo(page.getByText("By group", { exact: true }), 0.3)
          await page.locator("main [role=combobox]").last().click()
          await page.waitForTimeout(400)
          await page.getByRole("option", { name: "Logistics" }).click()
          await page.waitForTimeout(1200)
          await shot(page, "bygroup")
          await scrollTo(card(page, "access-group-people"), 0.4)
          await shot(page, "people")
        })
      },
    },
    "help-choose-approvers": {
      number: "26.3",
      title: "How do I choose who approves what?",
      level: "basic",
      action: APPROVERS,
      steps: [
        "Only a Super Admin sees this. Open Settings, and pick Approvers from the list at the top.",
        "Find the kind of approval. They're grouped, such as Purchasing.",
        "Press Add person under its list, and pick a name. It's saved right away.",
        "To take someone off a list, press the x beside their name.",
        "Department heads and HR aren't chosen here. Set them on the employee, in the Employee Directory.",
        "Who changed the lists, at the bottom, keeps the last 20 changes.",
      ],
      lines: [
        { text: "For Super Admins. Who may approve a Purchase Request? In Settings, open Approvers.", do: reach("Approvers", "lists", ["Settings", "Approvers"]) },
        { text: "Each approval has a list of people under it.", do: [{ ring: "css:.request-list", on: "list", pad: 8 }] },
        { text: "Tap Add person, and pick a name. It's saved right away.", do: [{ tap: "first:Add person", then: "names", on: "Add", look: "Hugo Demo" }, { tap: "Hugo Demo", then: "added", on: "name", look: "css:.request-list" }] },
        { text: "Tap the x to take someone off the list.", do: [{ ring: "css:.x-hugo", on: "x", pad: 8 }] },
        { text: "Heads and HR aren't chosen here. They're set on the employee, in the Employee Directory.", do: [{ show: "heads", on: "Heads", look: "Heads and HR" }, { ring: "Set on the employee, not here.", on: "employee", pad: 6 }] },
        { text: "At the bottom, you can see who changed a list, and when.", pause: 1, do: [{ show: "log", on: "bottom", look: "Who changed the lists" }, { ring: "css:.last-change", on: "changed", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await keeping([...LISTS, "ipas_signer_list_log"], async () => {
          const page = await section(open, shot, "ivy", "Approvers", "Heads and HR")
          const list = card(page, "approver-list-request_approvers")
          const mine = () => mark(list, "request-list")
          await mine()
          await shot(page, "lists")
          await list.getByText("Add person").click()
          await page.waitForTimeout(600)
          await shot(page, "names")
          await choose(page, "Hugo Demo")
          await saved(page, "List saved.")
          await mine()
          await mark(list.getByRole("button", { name: "Remove Hugo Demo" }), "x-hugo")
          await shot(page, "added")
          await scrollTo(page.getByText("Heads and HR", { exact: true }), 0.25)
          await shot(page, "heads")
          await inOfficeHours("ipas_signer_list_log", "created_at")
          await page.reload()
          await card(page, "approver-log-entry").first().waitFor()
          await page.waitForTimeout(900)
          await mark(card(page, "approver-log-entry").first(), "last-change")
          await scrollTo(card(page, "approver-log"), 0.4)
          await shot(page, "log")
        })
      },
    },
    "help-make-access-group": {
      number: "26.4",
      title: "How do I make a new Access Group?",
      level: "everyday",
      action: { label: "Open Access", to: "/settings?tab=access&view=group" },
      steps: [
        "Only a Super Admin can make one. In Settings, open Access and press By group.",
        "Press New group.",
        "Type its name, and a short description people will understand.",
        "Turn on each right it should give, and press Save.",
        "Under People in it, press Add person. They get the access right away.",
      ],
      lines: [
        { text: "Does a team need its own mix of access? Make a group for it. Only a Super Admin can.", do: [{ show: "page" }] },
        { text: "In Access, tap By group, then New group.", do: [{ tap: "By group", then: "bygroup", on: "By" }, { tap: "New group", then: "form", how: "up", on: "New", look: "Name*" }] },
        { text: "Type a name, and say in a few words what it's for.", do: [{ show: "named", on: "name", look: "Name*" }] },
        { text: "Turn on what the group should open, and tap Save.", do: [{ show: "rights", on: "Turn", look: "css:.right-tasks" }, { ring: "css:.right-tasks", on: "open", pad: 0 }, { tap: "Save", then: "made", how: "down", on: "Save", look: "What Booth Team gives" }] },
        { text: "Then tap Add person, for everyone who should be in it. They get the access at once.", pause: 1, do: [{ show: "empty", on: "Then", look: "People in it" }, { tap: "Add person", then: "names", on: "Add", look: "Leo Demo" }, { show: "people", on: "everyone", look: "css:.members" }] },
      ],
      async record({ open, shot }) {
        await keeping(ACCESS_TABLES, async () => {
          const page = await open("ivy", "/settings?tab=access", "Pick someone")
          await shot(page, "page")
          await page.getByText("By group", { exact: true }).click()
          await page.waitForTimeout(700)
          await shot(page, "bygroup")
          await page.getByRole("button", { name: "New group" }).click()
          await page.waitForTimeout(700)
          await shot(page, "form")
          const window = inWindow(page)
          await window.locator("input").first().fill("Booth Team")
          await window.getByRole("textbox").nth(1).fill("For the people who run our event booths")
          await shot(page, "named")
          await window.getByRole("switch", { name: "Sales" }).click()
          await window.getByRole("switch", { name: "Task Flow" }).click()
          await window.locator("li", { hasText: "Task Flow" }).evaluate((el) => el.classList.add("right-tasks"))
          await scrollTo(window.getByText("Task Flow", { exact: true }), 0.7)
          await shot(page, "rights")
          await window.getByRole("button", { name: "Save" }).click()
          await saved(page, "Access Group saved.")
          await shot(page, "made")
          const members = card(page, "access-group-people")
          await scrollTo(members, 0.35)
          await shot(page, "empty")
          await members.getByText("Add person").click()
          await page.waitForTimeout(600)
          await shot(page, "names")
          await choose(page, "Leo Demo")
          await members.getByText("Add person").click()
          await page.waitForTimeout(500)
          await choose(page, "Gina Demo")
          await saved(page, "Access saved.")
          await page.keyboard.press("Escape")
          await mark(members, "members")
          await shot(page, "people")
        })
      },
    },
    "help-full-or-view-only": {
      number: "26.5",
      title: "What is the difference between Full access and View only?",
      level: "everyday",
      action: { label: "Open Access", to: "/settings?tab=access&view=group" },
      steps: [
        "Full access lets people open that part and work in it. View only lets them look, but not change anything.",
        "Finance, Purchasing and Sales can be set to View only. The other rights are always Full access.",
        "To change it, open the group in Access, By group. Press Edit, choose the level beside the right, and press Save. Only a Super Admin can.",
        "If someone is in two groups that give the same right, the higher level counts.",
      ],
      lines: [
        { text: "Should they work in it, or only look? Each right in a group has a level.", do: [{ show: "group" }, { ring: "Full access", on: "level", pad: 8 }] },
        { text: "Full access means they can open it, and work in it. View only means they can look, but not change anything.", do: [{ rows: [["Full access", "Open it and work in it"], ["View only", "Look, but not change anything"]], says: ["Full", "View"], on: "Full" }] },
        { text: "To change it, tap Edit.", do: [{ show: "group", on: "change", look: "What Sales Visitors gives" }, { tap: "Edit", then: "form", how: "up", on: "Edit" }] },
        { text: "Pick View only beside the right, then save.", do: [{ show: "right", on: "Pick", look: "css:.level" }, { tap: "css:.level", then: "levels", on: "View", look: "View only" }, { show: "picked", on: "right", look: "css:.level" }, { tap: "Save", then: "after", how: "down", on: "save", look: "What Sales Visitors gives" }] },
        { text: "Finance, Purchasing and Sales have this choice. The others are always Full access.", do: [{ ring: "View only", on: "choice", pad: 8 }] },
        { text: "And if someone is in two groups, the higher level counts.", pause: 1, do: [{ show: "both", on: "two", look: "css:.sales-right" }, { ring: "css:.sales-right", on: "higher", pad: 0 }] },
      ],
      async record({ open, shot }) {
        await keeping(ACCESS_TABLES, async () => {
          const id = await db(people)
          const group = await rpc("ivy", "access_save_group", { p_group: null, p_name: "Sales Visitors", p_description: "For people who follow our deals", p_rights: { sales: "full" } })
          for (const who of ["ana", "leo"]) await rpc("ivy", "access_add_member", { p_employee: id[who], p_group: group })
          const page = await open("ivy", `/settings?tab=access&view=group&group=${group}`, "What Sales Visitors gives")
          await shot(page, "group")
          await page.getByRole("button", { name: "Edit" }).click()
          await page.waitForTimeout(700)
          await shot(page, "form")
          const window = inWindow(page)
          const level = window.getByRole("combobox")
          await mark(level, "level")
          await scrollTo(level, 0.5)
          await shot(page, "right")
          await level.click()
          await page.waitForTimeout(500)
          await shot(page, "levels")
          await page.getByRole("option", { name: "View only" }).click()
          await page.waitForTimeout(500)
          await mark(level, "level")
          await shot(page, "picked")
          await window.getByRole("button", { name: "Save" }).click()
          await saved(page, "Access Group saved.")
          await shot(page, "after")
          const ana = await open("ivy", `/settings?tab=access&person=${id.ana}`, "What they can open")
          const rights = card(ana, "access-rights")
          await mark(rights, "rights")
          await mark(rights.locator("li", { hasText: "Sales" }).first(), "sales-right")
          await scrollTo(rights, 0.62)
          await shot(ana, "both")
        })
      },
    },
    "help-approval-steps": {
      number: "26.6",
      title: "How do I change the steps of an approval?",
      level: "everyday",
      action: APPROVERS,
      steps: [
        "Only a Super Admin can. In Settings, open Approvers, and find the kind of approval, such as Overtime.",
        "Turn on Two people if two of them must say yes to that step.",
        "Turn off On to skip the step.",
        "A faded switch is locked, because the ERP needs that step.",
        "A change is for new requests only. The ones already waiting keep their old steps.",
        "On S0 Evaluation approval, you can also choose if a no blocks the next move, or only warns.",
      ],
      lines: [
        { text: "Must the head still approve overtime before HR? A Super Admin can change that, in Approvers.", do: [{ show: "page" }, { show: "overtime", on: "change", look: "css:.overtime" }] },
        { text: "Each approval shows its steps, in order.", do: [{ ring: "css:.steps", on: "steps", pad: 4 }] },
        { text: "Two people means two of them must say yes.", do: [{ ring: "css:.two", on: "Two", pad: 6 }] },
        { text: "Turn this off, and the step is skipped. New requests go straight to HR.", do: [{ tap: "css:.on [role=switch]", then: "off", on: "off", look: "css:.overtime" }, { ring: "css:.hr-step", on: "HR", pad: 0 }] },
        { text: "The faded switches are locked. The ERP needs those steps.", do: [{ ring: "css:.hr-step", on: "locked", pad: 0 }] },
        { text: "Requests that are already waiting keep their old steps.", pause: 1, do: [{ look: "css:.overtime", on: "waiting" }] },
      ],
      async record({ open, shot }) {
        await keeping(["approval_steps"], async () => {
          const page = await open("ivy", "/settings?tab=approvers", "Heads and HR")
          await shot(page, "page")
          const entry = card(page, "approver-entry-overtime")
          const head = card(page, "approval-step-overtime-head")
          const marks = async () => {
            await mark(entry, "overtime")
            await mark(card(page, "approval-steps-overtime"), "steps")
            await mark(card(page, "approval-step-overtime-hr"), "hr-step")
            const on = head.getByRole("switch", { name: "Department head: on" })
            await on.evaluate((el) => el.parentElement.classList.add("on"))
            await head.getByRole("switch", { name: "Department head: two people" }).evaluate((el) => el.parentElement.classList.add("two"))
          }
          await marks()
          await scrollTo(entry, 0.25)
          await shot(page, "overtime")
          await head.getByRole("switch", { name: "Department head: on" }).click()
          await saved(page, /^Step saved/)
          await marks()
          await shot(page, "off")
        })
      },
    },
    "help-add-room": {
      number: "26.7",
      title: "How do I add a meeting room, or switch one off?",
      level: "everyday",
      action: { label: "Open Venues", to: "/settings?tab=venues" },
      steps: [
        "HR and Super Admins can do this. In Settings, open Venues.",
        "Type the name of the new room, and press Add.",
        "Use the arrows to change the order. To rename a room, type over its name.",
        "Turn its switch off when nobody should book it. It's no longer offered in the Activity form.",
        "Meetings already in that room stay as they are.",
        "A room that no meeting has ever used can be deleted, with the bin.",
      ],
      lines: [
        { text: "Is there a new meeting room? HR or a Super Admin adds it in Settings, under Venues.", do: reach("Venues", "venues", ["Settings", "Venues"]) },
        { text: "Type its name, and tap Add.", do: [{ show: "typed", on: "Type", look: "css:.new-venue" }, { tap: "Add", then: "added", on: "Add", look: "css:.added-row" }] },
        { text: "The room is on the list now, and people can book it.", do: [{ ring: "css:.added-row", on: "list", pad: 0 }] },
        { text: "Is a room closed for a while? Turn its switch off.", do: [{ tap: "css:.old-row [role=switch]", then: "off", on: "Turn", look: "css:.old-row" }] },
        { text: "Nobody can pick it for a new meeting. Meetings already there stay as they are.", pause: 1, do: [{ ring: "css:.old-row", on: "new", pad: 0 }] },
      ],
      async record({ open, shot }) {
        await keeping(["calendar_venues"], async () => {
          const page = await section(open, shot, "finn", "Venues", "A Venue that")
          const row = (name) => page.locator("main li").filter({ has: page.getByLabel(`Name of ${name}`) })
          await mark(row("Admin Office"), "old-row")
          await shot(page, "venues")
          const name = page.getByPlaceholder("New Venue name")
          await name.fill("Training Room")
          await mark(name, "new-venue")
          await shot(page, "typed")
          await page.getByRole("button", { name: "Add", exact: true }).click()
          await saved(page, "Venue added.")
          await mark(row("Training Room"), "added-row")
          await mark(row("Admin Office"), "old-row")
          await shot(page, "added")
          await row("Admin Office").getByRole("switch").click()
          await page.waitForTimeout(1500)
          await shot(page, "off")
        })
      },
    },
    "help-activity-rules": {
      number: "26.8",
      title: "How do I set the rules for each kind of Activity?",
      level: "everyday",
      action: { label: "Open Activities", to: "/settings?tab=activities" },
      steps: [
        "HR and Super Admins can do this. In Settings, open Activities.",
        "Press a type, such as Event, to open it. You can change its name and colour.",
        "Who can file it: everyone, or only department heads and the people you add.",
        "Waits for HR: turn it on if HR must say yes first. A Meeting only waits when it uses a room.",
        "Rules for every type, below, has the hours, the reminder, the longest range and guests.",
        "A change is for new Activities and edits only. The ones already filed stay as they are.",
      ],
      lines: [
        { text: "Who may put an Event on the Calendar? HR sets that in Settings, under Activities.", do: reach("Activities", "types", ["Settings", "Activities"]) },
        { text: "Tap a type to open its rules.", do: [{ show: "list", on: "Tap", look: "Event" }, { tap: "Event", then: "event", on: "type", look: "css:.who" }] },
        { text: "Here you choose who can file it. Let's make it everyone.", do: [{ tap: "css:.who", then: "choices", on: "choose", look: "Everyone" }, { tap: "Everyone", then: "everyone", on: "everyone", look: "css:.who" }] },
        { text: "Turn on Waits for HR, if HR must say yes first.", do: [{ tap: "css:.waits [role=switch]", then: "waits", on: "on", look: "css:.waits" }] },
        { text: "Below are the rules for every type, such as the hours and the reminder.", do: [{ show: "general", on: "Below", look: "Rules for every type" }, { ring: "Reminder", on: "reminder", up: 2, pad: 0 }] },
        { text: "A change is for new Activities. The ones already filed stay the same.", pause: 1, do: [{ show: "top", on: "change", look: "css:.promise" }, { ring: "css:.promise", on: "filed", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await keeping(["activity_type_settings", "activity_general_settings"], async () => {
          const page = await section(open, shot, "finn", "Activities", "Rules for every type")
          await shot(page, "types")
          const event = card(page, "activity-type-EVENT")
          await scrollTo(event, 0.12)
          await shot(page, "list")
          await event.getByText("Event", { exact: true }).first().click()
          await page.waitForTimeout(800)
          const marks = async () => {
            await mark(event, "event")
            await mark(event.getByRole("combobox"), "who")
            await event.getByText("Waits for HR", { exact: true }).last().evaluate((el) => el.parentElement.parentElement.classList.add("waits"))
          }
          await marks()
          await scrollTo(event, 0.12)
          await shot(page, "event")
          await event.getByRole("combobox").click()
          await page.waitForTimeout(500)
          await shot(page, "choices")
          await page.getByRole("option", { name: "Everyone" }).click()
          await saved(page, /^Saved/)
          await marks()
          await shot(page, "everyone")
          await event.getByRole("switch", { name: "Event waits for HR" }).click()
          await saved(page, /^Saved/)
          await marks()
          await shot(page, "waits")
          await scrollTo(page.getByText("Rules for every type"), 0.12)
          await shot(page, "general")
          await scrollTo(page.getByText(/^These are the rules for filing/), 0.4)
          await mark(page.getByText(/^These are the rules for filing/), "promise")
          await shot(page, "top")
        })
      },
    },
    "help-set-up-facilities": {
      number: "26.9",
      title: "How do I set up the areas to clean, and the office map?",
      level: "everyday",
      action: { label: "Open Facilities settings", to: "/settings?tab=facilities" },
      steps: [
        "HR and Super Admins set the areas. In Settings, open Facilities.",
        "Type the name of a new area and press Add. Then fill in its floor.",
        "Choose Every day, or Chosen weekdays, and tick the days.",
        "Pick its room on the map, if that floor is drawn.",
        "Turn an area off when it's no longer cleaned. It leaves the list from that day, and its history stays.",
        "A Super Admin loads the map from a file, under Office map. An area with the same name as a room is joined to it.",
      ],
      lines: [
        { text: "Is there one more area to clean? In Settings, open Facilities.", do: reach("Facilities", "areas", ["Settings", "Facilities"]) },
        { text: "Type its name, and tap Add.", do: [{ show: "typed", on: "Type", look: "css:.new-area" }, { tap: "Add", then: "added", on: "Add", look: "css:.new-area" }] },
        { text: "Now give it a floor.", do: [{ show: "bare", on: "Now", look: "css:.hallway" }, { show: "floor", on: "floor", look: "css:.hallway" }] },
        { text: "Choose the days it's cleaned, and pick its room on the map.", do: [{ show: "days", on: "days", look: "css:.hallway" }, { show: "room", on: "room", look: "css:.hallway" }, { ring: "css:.map-room", on: "map", pad: 6 }] },
        { text: "Turn the switch off for an area nobody cleans anymore. Its history stays.", do: [{ ring: "css:.hallway [role=switch]", on: "switch", pad: 8 }] },
        { text: "The map itself comes from a file. Only a Super Admin can load it, here at the bottom.", pause: 1, do: [{ show: "map", on: "map", look: "Office map" }, { ring: "Choose file", on: "load", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await keeping(["facility_areas", "facility_maps"], async () => {
          const page = await section(open, shot, "ivy", "Facilities", "The areas that get cleaned")
          await shot(page, "areas")
          const name = page.getByPlaceholder("New area name")
          await mark(name, "new-area")
          await name.fill("Hallway")
          await shot(page, "typed")
          await page.getByRole("button", { name: "Add", exact: true }).click()
          await saved(page, "Area added.")
          await shot(page, "added")
          const row = page.locator('main li[aria-label="Hallway"]')
          await mark(row, "hallway")
          await scrollTo(row, 0.4)
          await shot(page, "bare")
          await page.getByLabel("Floor of Hallway").fill("1")
          await page.getByLabel("Floor of Hallway").press("Enter")
          await page.waitForTimeout(1800)
          await mark(row, "hallway")
          await shot(page, "floor")
          await row.getByRole("combobox").first().click()
          await page.waitForTimeout(400)
          await page.getByRole("option", { name: "Chosen weekdays" }).click()
          await page.waitForTimeout(1800)
          await scrollTo(row, 0.4)
          await shot(page, "days")
          await row.getByRole("combobox").nth(1).click()
          await page.waitForTimeout(400)
          await page.getByRole("option", { name: "Hallway" }).click()
          await page.waitForTimeout(1800)
          await mark(row.getByRole("combobox").nth(1), "map-room")
          await shot(page, "room")
          await scrollTo(page.getByText("Office map", { exact: true }), 0.5)
          await shot(page, "map")
        })
      },
    },
    "help-make-employee-group": {
      number: "26.10",
      title: "How do I make an Employee Group, and what is it for?",
      level: "everyday",
      action: { label: "Open Employee Groups", to: "/settings?tab=groups" },
      steps: [
        "An Employee Group is a list of people with one name. The Sales Flow uses it, so you pick the group instead of each person.",
        "Only a Super Admin can make one. In Settings, open Employee Groups and press New Group.",
        "Type its name and press Create.",
        "Under Hand-picked people, press Add person. Under Whole Teams, press Add Team to put a whole team in.",
        "Resolves to shows everyone in it today. When someone joins or leaves that team, the group follows.",
        "It gives no access. Access Groups do that.",
      ],
      lines: [
        { text: "Do you keep picking the same people in the Sales Flow? Put them in an Employee Group.", do: [{ show: "page" }] },
        { text: "Tap New Group, type a name, and tap Create.", do: [{ tap: "New Group", then: "form", on: "New", look: "Name*" }, { show: "named", on: "name", look: "Name*" }, { tap: "Create", then: "made", on: "Create", look: "css:.tender" }] },
        { text: "Add people one by one, or add a whole team.", do: [{ show: "person", on: "people", look: "Hand-picked people" }, { show: "team", on: "whole", look: "Whole Teams" }, { ring: "Whole Teams", on: "team", up: 1, pad: 6 }] },
        { text: "This shows everyone in it today.", do: [{ ring: "Resolves to*", on: "everyone", up: 1, pad: 6 }] },
        { text: "When someone joins that team, they're in the group too.", do: [] },
        { text: "It's only a list. It doesn't give anyone access. Access Groups do that.", pause: 1, do: [{ look: "css:.tender", on: "list" }] },
      ],
      async record({ open, shot }) {
        await keeping(["employee_groups", "employee_group_members", "employee_group_teams"], async () => {
          for (const table of ["employee_group_members", "employee_group_teams", "employee_groups"]) await db((client) => client.query(`delete from public.${table}`))
          const page = await open("ivy", "/settings?tab=groups", "Named sets of people")
          await shot(page, "page")
          await page.getByRole("button", { name: "New Group" }).click()
          await page.waitForTimeout(500)
          await shot(page, "form")
          await page.getByPlaceholder("e.g. Purchasing").fill("Tender team")
          await shot(page, "named")
          await page.locator("main").getByRole("button", { name: "Create", exact: true }).click()
          await saved(page, "Employee Group created.")
          const box = page.locator("main .rounded-xl").filter({ hasText: "Hand-picked people" }).last()
          await mark(box, "tender")
          await scrollTo(box, 0.15)
          await shot(page, "made")
          for (const who of ["Ana Demo", "Leo Demo"]) {
            await page.getByText("Add person").click()
            await page.waitForTimeout(500)
            await choose(page, who)
            await page.keyboard.press("Escape")
          }
          await shot(page, "person")
          await page.getByText("Add Team").click()
          await page.waitForTimeout(500)
          await page.getByText(/finance/i).last().click()
          await page.waitForTimeout(1500)
          await page.keyboard.press("Escape")
          await page.waitForTimeout(400)
          await mark(box, "tender")
          await shot(page, "team")
        })
      },
    },
    "help-purchasing-lists": {
      number: "26.11",
      title: "How does Purchasing change its lists: request types, units and document kinds?",
      level: "everyday",
      action: { label: "Open Purchasing settings", to: "/settings?tab=purchasing" },
      steps: [
        "Purchasing and Super Admins can do this. In Settings, open Purchasing.",
        "IPAS lists, at the top, has the payment methods, charge kinds, freight services, document kinds and more. Pick one to see it.",
        "Request types and Request units are further down.",
        "To add one, type its name and press Add. The arrows change the order, and the pencil renames it.",
        "Turn a switch off to stop offering it. Requests that already use it keep it.",
        "Nothing on these lists is ever deleted.",
      ],
      lines: [
        { text: "Is something missing when you pick a type, a unit or a document kind? In Settings, open Purchasing.", do: [{ show: "home" }, { tap: "css:.purchasing-tab", then: "ipas", on: "Purchasing" }] },
        { text: "The IPAS lists are at the top. Document kinds is one of them.", do: [{ ring: "IPAS lists", on: "top", up: 1, pad: 0 }, { show: "kinds", on: "Document", look: "css:.kinds-pill" }, { ring: "css:.kinds-pill", on: "one", pad: 6 }] },
        { text: "Request types and units are below.", do: [{ show: "requesttypes", on: "types", look: "css:.types" }] },
        { text: "Type a new one, and tap Add.", do: [{ show: "typed", on: "Type", look: "css:.new-type" }, { tap: "css:.add-type", then: "added", on: "Add", look: "css:.added" }] },
        { text: "The pencil renames it. The switch stops offering it for new requests.", do: [{ ring: "css:.pencil", on: "pencil", pad: 8 }, { tap: "css:.old [role=switch]", then: "off", on: "switch", look: "css:.old" }] },
        { text: "Old requests keep it, so nothing here is ever deleted.", pause: 1, do: [{ ring: "css:.old", on: "keep", pad: 0 }] },
      ],
      async record({ open, shot }) {
        await keeping(["purchase_request_types"], async () => {
          const page = await open("dan", "/settings", "App preferences")
          const tab = page.locator("main").getByText("Purchasing", { exact: true }).first()
          await mark(tab, "purchasing-tab")
          await shot(page, "home")
          await tab.click()
          await page.getByText("Bank Deposit").first().waitFor()
          await page.waitForTimeout(1200)
          const lists = card(page, "ipas-lists")
          await mark(lists, "lists")
          await hideAmounts(page)
          await shot(page, "ipas")
          await lists.getByText("Document kinds", { exact: true }).click()
          await page.waitForTimeout(1200)
          await mark(lists, "lists")
          await mark(lists.getByText("Document kinds", { exact: true }), "kinds-pill")
          // A recording forgets how far a strip is scrolled sideways, so the strip is moved instead
          await lists.locator(".overflow-x-auto").first().evaluate((strip) => {
            const by = strip.scrollLeft
            strip.style.scrollBehavior = "auto"
            strip.scrollLeft = 0
            strip.firstElementChild.style.marginLeft = `-${by}px`
          })
          await hideAmounts(page)
          await shot(page, "kinds")
          await lists.locator(".overflow-x-auto").first().evaluate((strip) => (strip.firstElementChild.style.marginLeft = ""))
          const types = card(page, "request-types-settings")
          const row = (name) => types.locator("li").filter({ hasText: name })
          const marks = async () => {
            await hideAmounts(page)
            await mark(types, "types")
            await mark(types.locator("input").first(), "new-type")
            await mark(types.getByRole("button", { name: "Add" }), "add-type")
            await mark(row("Repairs"), "old")
          }
          await marks()
          await scrollTo(types, 0.02)
          await shot(page, "requesttypes")
          await types.locator("input").first().fill("Safety gear")
          await hideAmounts(page)
          await shot(page, "typed")
          await types.getByRole("button", { name: "Add" }).click()
          await saved(page, "Safety gear added.")
          await marks()
          await mark(row("Safety gear"), "added")
          await hideAmounts(page)
          await mark(row("Safety gear").getByRole("button", { name: /^Rename/ }), "pencil")
          await shot(page, "added")
          await row("Repairs").getByRole("switch").click()
          await saved(page, /^Repairs switched off/)
          await marks()
          await shot(page, "off")
        })
      },
    },
    "help-post-announcement": {
      number: "26.12",
      title: "How do I post an announcement for everyone?",
      level: "everyday",
      action: { label: "Open System Announcements", to: "/settings?tab=announcements" },
      steps: [
        "Only a Super Admin can post one. In Settings, open System Announcements and press Manage Updates.",
        "Type the message, up to 2,000 characters.",
        "Choose what it is: Announcement, New Feature or System Fix.",
        "Press Send Broadcast. It shows at the top of everyone's Dashboard.",
        "It takes itself down after 24 hours. To take it down sooner, turn off its switch under History.",
        "Turn the switch on again to show it for 24 more hours.",
      ],
      lines: [
        { text: "Do you have news for everyone? A Super Admin posts it in Settings, under System Announcements.", do: [...reach("System Announcements", "page", ["Settings", "System"]), { look: "Manage Updates", on: "Announcements" }] },
        { text: "Tap Manage Updates, and type your message.", do: [{ tap: "Manage Updates", then: "compose", on: "Manage", look: "css:.message" }, { show: "typed", on: "type", look: "css:.message" }] },
        { text: "Choose Announcement, and tap Send Broadcast.", do: [{ tap: "css:.kind", then: "chosen", on: "Announcement", look: "css:.kind" }, { tap: "Send Broadcast", then: "sent", on: "Send", look: "css:.posted" }] },
        { text: "It shows on everyone's Dashboard.", do: [{ show: "dashboard", how: "side", on: "shows", look: "css:.banner" }, { person: "Ben, warehouse", on: "everyone's" }, { ring: "css:.banner", on: "Dashboard", pad: 4 }] },
        { text: "After 24 hours, it takes itself down. To take it down sooner, turn off its switch.", pause: 1, do: [{ show: "sent", how: "side", on: "sooner", look: "css:.posted" }, { person: "Ivy, Super Admin", on: "turn" }, { tap: "css:.posted [role=switch]", then: "off", on: "switch", look: "css:.posted" }] },
      ],
      async record({ open, shot }) {
        await keeping(["system_updates"], async () => {
          await db((client) => client.query("delete from public.system_updates"))
          const page = await section(open, shot, "ivy", "System Announcements", "System updates banner")
          await shot(page, "page")
          await page.getByRole("button", { name: "Manage Updates" }).click()
          await page.waitForTimeout(700)
          const box = page.locator("main textarea").first()
          await mark(box, "message")
          const kind = page.locator("main button").filter({ hasText: "General company-wide notice" })
          await mark(kind, "kind")
          await shot(page, "compose")
          await box.fill("The office is closed on Friday for the year-end cleaning. Please take your things home on Thursday.")
          await shot(page, "typed")
          await kind.click()
          await page.waitForTimeout(400)
          await mark(kind, "kind")
          await scrollTo(kind, 0.4)
          await shot(page, "chosen")
          await page.getByRole("button", { name: "Send Broadcast" }).click()
          await saved(page, /broadcasted successfully/)
          const posted = page.locator("main .rounded-xl").filter({ has: page.locator('[role=switch]') }).last()
          await mark(posted, "posted")
          await scrollTo(posted, 0.5)
          await shot(page, "sent")
          const ben = await open("ben", "/", "The office is closed")
          await ben.waitForTimeout(1500)
          await mark(ben.locator(".rounded-xl").filter({ hasText: "The office is closed" }).last(), "banner")
          await shot(ben, "dashboard")
          await posted.getByRole("switch").click()
          await saved(page, "Banner deactivated.")
          await mark(posted, "posted")
          await scrollTo(posted, 0.5)
          await shot(page, "off")
        })
      },
    },
    "help-beta-tag": {
      number: "26.13",
      title: "How do I put a Beta tag on a page, or take it off?",
      level: "everyday",
      action: { label: "Open Beta tags", to: "/settings?tab=beta" },
      steps: [
        "A Beta tag tells people that a page is still being tried out. It doesn't hide the page or change what it does.",
        "Only a Super Admin can change it. In Settings, open Beta tags.",
        "Find the page in its menu group, and turn its switch on.",
        "Whole group puts the tag on the name of the whole menu group.",
        "Everyone sees the tag in the side menu. When the page is ready, turn the switch off.",
      ],
      lines: [
        { text: "Is a page still being tried out? Put a Beta tag on it, so people know.", do: [{ show: "side", look: "css:.in-menu" }, { ring: "css:.in-menu", on: "Beta", pad: 0 }] },
        { text: "Only a Super Admin can. In Settings, open Beta tags.", do: [{ show: "home", how: "side" }, { tap: "css:.sections", then: "menu", on: "Settings", look: "Beta tags" }, { tap: "Beta tags", then: "tags", on: "Beta" }] },
        { text: "Find the page, and turn its switch on.", do: [{ show: "before", on: "Find", look: "css:.page-row" }, { tap: "css:.page-row [role=switch]", then: "after", on: "switch", look: "css:.page-row" }] },
        { text: "Now everyone sees Beta beside it in the menu. The page works as before.", do: [{ show: "side", how: "side", on: "everyone", look: "css:.in-menu" }, { ring: "css:.in-menu", on: "menu", pad: 0 }] },
        { text: "When the page is ready, turn the switch off again.", pause: 1, do: [{ show: "after", how: "side", on: "ready", look: "css:.page-row" }, { tap: "css:.page-row [role=switch]", then: "before", on: "switch", look: "css:.page-row" }] },
      ],
      async record({ open, shot }) {
        await keeping(["app_settings"], async () => {
          await db((client) => client.query("insert into public.app_settings (id) values (true) on conflict do nothing"))
          await db((client) => client.query("update public.app_settings set nav_beta = '{}'"))
          const page = await section(open, shot, "ivy", "Beta tags", "Whole group")
          await shot(page, "tags")
          const row = page.locator("main li").filter({ has: page.getByRole("switch", { name: /: Files$/ }) }).first()
          await mark(row, "page-row")
          await scrollTo(row, 0.45)
          await shot(page, "before")
          await row.getByRole("switch").click()
          await saved(page, /is now marked Beta/)
          await mark(row, "page-row")
          await shot(page, "after")
          const ana = await open("ana", "/files")
          await ana.waitForTimeout(1500)
          await menu(ana).click()
          await ana.waitForTimeout(900)
          const link = ana.locator('a[href="/files"]').last()
          await link.scrollIntoViewIfNeeded()
          await mark(link, "in-menu")
          await shot(ana, "side")
        })
      },
    },
    "help-yearly-record": {
      number: "26.14",
      title: "How do I make the yearly record?",
      level: "everyday",
      action: { label: "Open Yearly record", to: "/settings?tab=yearly-record" },
      steps: [
        "The yearly record keeps one year's records as Excel files, and the signed forms as PDFs. Nothing is removed from the ERP.",
        "Only a Super Admin can make it. In Settings, open Yearly record.",
        "Pick the year, and press Make yearly record.",
        "You can leave the page. The Excel files come first, and the PDFs start within the hour.",
        "When it's ready, press Download all for one zip file, or the arrow beside one file.",
        "You can make it again anytime. The new one takes the place of the old one.",
      ],
      lines: [
        { text: "Do you need a copy of the whole year? Make the yearly record. It's for Super Admins.", do: [...reach("Yearly record*", "page", ["need", "yearly"]), { look: "Make yearly record", on: "record" }] },
        { text: "Pick the year, and tap Make yearly record.", do: [{ ring: "css:.year", on: "year", pad: 6 }, { tap: "Make yearly record", then: "making", on: "Make", look: "css:.progress" }] },
        { text: "You can leave the page. The ERP keeps working on it.", do: [{ ring: "css:.progress", on: "working", pad: 4 }] },
        { text: "The Excel files come first. The PDFs of signed forms start within the hour.", do: [{ show: "pdfs", on: "PDFs", look: "css:.progress" }, { ring: "css:.progress", on: "hour", pad: 4 }] },
        { text: "When it's ready, tap Download all. Nothing is removed from the ERP.", pause: 1, do: [{ show: "ready", on: "ready", look: "css:.record" }, { ring: "Download all", on: "Download", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await keeping(RECORD_TABLES, async () => {
          await noRecords()
          const startedAtNine = () => db((client) => client.query("update public.yearly_record_events set created_at = $1 where action = 'started'", [at(0, 9)]))
          functions["yearly-record"] = () => ({ ok: true })
          try {
            const page = await section(open, shot, "ivy", /^Yearly record/, "Make yearly record")
            await mark(page.locator("main [role=combobox]").last(), "year")
            await shot(page, "page")
            await page.getByRole("button", { name: "Make yearly record" }).click()
            await page.getByText(/^Making file/).waitFor()
            await startedAtNine()
            await excelDone(3)
            await page.getByText("Making file 4 of 10…").waitFor()
            await mark(page.getByText(/^Making file/), "progress")
            await shot(page, "making")
            await excelDone(10)
            await db((client) => client.query("update public.yearly_record_runs set stage = 'pdfs' where status = 'running'"))
            const waiting = page.getByText(/PDFs start within the hour/)
            await waiting.waitFor()
            await mark(waiting, "progress")
            await shot(page, "pdfs")
            await finishRecord()
            await startedAtNine()
            await page.reload()
            await page.getByText("Download all").waitFor()
            await page.waitForTimeout(900)
            const record = page.locator("main section, main .rounded-xl").filter({ hasText: "Download all" }).last()
            await mark(record, "record")
            await scrollTo(page.getByText("Download all"), 0.35)
            await shot(page, "ready")
          } finally {
            delete functions["yearly-record"]
          }
        })
      },
    },
    "help-removed-access-group": {
      number: "26.15",
      title: "What happens when I remove an Access Group?",
      level: "tricky",
      action: { label: "Open Access", to: "/settings?tab=access&view=group" },
      steps: [
        "Everyone in the group loses what only that group gave, right away. If another group gives them the same, they keep it.",
        "Before you remove a group, look at People in it. Put them in another group first, if they still need the access.",
        "A removed group can't be brought back, but you can make it again.",
        "Press History in Access. It shows what the group gave, and who was in it.",
        "Then press New group, turn on the same rights, and add the same people.",
        "The Super Admin and HR groups can't be removed.",
      ],
      lines: [
        { text: "Careful with Remove. It takes the access away from everyone in the group, at once.", do: [{ show: "group" }, { ring: "Remove", on: "Remove", pad: 8 }] },
        { text: "The ERP first tells you how many people are in it.", do: [{ show: "sure", on: "tells", look: "css:.sure" }, { ring: "css:.sure", on: "people", pad: 6 }] },
        { text: "Did you remove it by mistake? You can't bring it back, but you can make it again.", do: [{ show: "gone", how: "down", on: "remove" }] },
        { text: "Tap History. It shows what the group gave, and who was in it.", do: [{ tap: "History", then: "history", on: "History", look: "css:.gave" }, { ring: "css:.gave", on: "gave", pad: 4 }, { ring: ["css:.was-in-0", "css:.was-in-1"], on: "who", pad: 4 }] },
        { text: "Then go to By group, tap New group, turn on the same rights, and add those people.", pause: 1, do: [{ tap: "By group", then: "bygroup", on: "By" }, { ring: "New group", on: "New", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await keeping(ACCESS_TABLES, async () => {
          const id = await db(people)
          // Only this group's own lines in the history
          await db(async (client) => {
            await client.query("set session_replication_role = replica")
            await client.query("delete from public.access_log")
          })
          const group = await rpc("ivy", "access_save_group", { p_group: null, p_name: "Booth Team", p_description: "For the people who run our event booths", p_rights: { sales: "full", retail: "full" } })
          for (const who of ["leo", "gina"]) await rpc("ivy", "access_add_member", { p_employee: id[who], p_group: group })
          await inOfficeHours("access_log", "created_at", 9)
          const page = await open("ivy", `/settings?tab=access&view=group&group=${group}`, "What Booth Team gives")
          await scrollTo(page.getByText("What Booth Team gives"), 0.3)
          await shot(page, "group")
          await page.getByRole("button", { name: "Remove", exact: true }).click()
          await page.waitForTimeout(700)
          await mark(page.getByText(/They lose what only this group gives/), "sure")
          await shot(page, "sure")
          await page.getByRole("button", { name: "Remove group" }).click()
          await saved(page, "Access Group removed.")
          await scrollTo(page.getByText("By person", { exact: true }), 0.35)
          await shot(page, "gone")
          await inOfficeHours("access_log", "created_at", 14)
          // One after the other, as they happened: made then filled, emptied then removed
          await db(async (client) => {
            await client.query("set session_replication_role = replica")
            await client.query("update public.access_log set created_at = created_at + interval '2 minutes' where action in ('added', 'group_removed')")
          })
          await page.goto(page.url().replace(/view=[a-z]+/, "view=history"))
          await page.reload()
          const lines = card(page, "access-history-entry")
          await lines.first().waitFor()
          await page.waitForTimeout(900)
          await mark(lines.filter({ hasText: "removed the Booth Team" }).first(), "gave")
          await lines.filter({ hasText: /removed (Leo|Gina) Demo from Booth Team/ }).evaluateAll((all) => all.forEach((el, i) => el.classList.add(`was-in-${i}`)))
          await scrollTo(page.getByText("By person", { exact: true }), 0.15)
          await shot(page, "history")
          await page.getByText("By group", { exact: true }).click()
          await page.waitForTimeout(900)
          await shot(page, "bygroup")
        })
      },
    },
    "help-cannot-delete-setting": {
      number: "26.16",
      title: "Why can't I delete this room or list item?",
      level: "tricky",
      action: { label: "Open Venues", to: "/settings?tab=venues" },
      steps: [
        "It's in use. Records that already have it still need its name.",
        "Switch it off instead. It's no longer offered for new records, and the old ones keep it.",
        "A Venue can be deleted only when it has no Activities. The message tells you when it has some.",
        "An Employee Group that a Sales Flow uses can't be deleted. Press Archive instead.",
        "Purchasing's lists have no delete at all, only a switch.",
        "Do you need it again? Turn the switch back on.",
      ],
      lines: [
        { text: "You tried to delete a room, and the ERP said no.", do: [{ show: "venues" }, { show: "asked", on: "delete", look: "css:.ask" }, { show: "refused", on: "no", look: "css:.why" }] },
        { text: "It's in use. There are Activities in that room, so the ERP has to keep it.", do: [{ ring: "css:.why", on: "use", pad: 4 }] },
        { text: "Turn its switch off instead.", do: [{ show: "venues", on: "Turn", look: "css:.old-row" }, { tap: "css:.old-row [role=switch]", then: "off", on: "switch", look: "css:.old-row" }] },
        { text: "Nobody can pick it anymore, and the old records still show its name.", do: [{ ring: "css:.old-row", on: "pick", pad: 0 }] },
        { text: "It's the same for an Employee Group that a Sales Flow uses. You can't delete it, so archive it.", pause: 1, do: [{ show: "group", how: "side", on: "Employee", look: "Archive" }, { ring: "Archive", on: "archive", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await activities()
        await keeping(["calendar_venues", "employee_groups", "employee_group_members", "employee_group_teams"], async () => {
          for (const table of ["employee_group_members", "employee_group_teams", "employee_groups"]) await db((client) => client.query(`delete from public.${table}`))
          const page = await open("ivy", "/settings?tab=venues", "A Venue that")
          const row = page.locator("main li").filter({ has: page.getByLabel("Name of Conference Room") })
          await mark(row, "old-row")
          await shot(page, "venues")
          await page.getByRole("button", { name: "Delete Conference Room" }).click()
          await page.waitForTimeout(700)
          await mark(page.getByText("Delete Conference Room?"), "ask")
          await shot(page, "asked")
          await page.getByRole("button", { name: "Delete", exact: true }).click()
          const why = page.getByText(/so it cannot be deleted/)
          await why.waitFor()
          await page.waitForTimeout(700)
          await mark(why, "why")
          await withNotice(page)
          await shot(page, "refused")
          await why.waitFor({ state: "hidden", timeout: 12000 }).catch(() => {})
          await row.getByRole("switch").click()
          await page.waitForTimeout(1500)
          await mark(row, "old-row")
          await shot(page, "off")
          const id = await db(people)
          await db(async (client) => {
            const group = (await client.query("insert into public.employee_groups (name, created_by) values ('Tender team', $1) returning id", [id.ivy])).rows[0].id
            for (const who of ["ana", "leo"]) await client.query("insert into public.employee_group_members (group_id, employee_id) values ($1, $2)", [group, id[who]])
          })
          const groups = await open("ivy", "/settings?tab=groups", "Tender team")
          await groups.getByText("Tender team").first().click()
          await groups.waitForTimeout(700)
          await scrollTo(groups.getByRole("button", { name: "Archive" }), 0.6)
          await shot(groups, "group")
        })
      },
    },
    "help-hr-cannot-change": {
      number: "26.17",
      title: "HR can see it, but not change it. Why?",
      level: "tricky",
      action: ACCESS,
      steps: [
        "Some settings are only for a Super Admin. A small lock beside a name shows that. Hover over it on a PC to read why.",
        "In Access, HR can give and take most groups. Super Admin, Leave management and Flow editor are only for a Super Admin.",
        "HR also can't change their own Purchasing, Finance or Logistics access.",
        "HR can see each Access Group, but only a Super Admin can make, change or remove one.",
        "Approvers, Employee Groups, Beta tags, Yearly record and System Announcements don't show on HR's list at all.",
        "Need one of these changed? Ask a Super Admin.",
      ],
      lines: [
        { text: "You're in HR, and this switch won't move.", do: [{ show: "locked" }, { person: "Finn, HR", on: "HR" }, { ring: "css:.locked-one", on: "switch", pad: 0 }] },
        { text: "The small lock means only a Super Admin can change it.", do: [{ ring: "css:.lock", on: "lock", pad: 8 }] },
        { text: "HR can give most groups, such as Sales. The ones with a lock are for a Super Admin.", do: [{ show: "open", on: "give", look: "css:.free-one" }, { ring: "css:.free-one", on: "Sales", pad: 0 }] },
        { text: "It's the same in By group. HR sees what a group gives, but there's no Edit button.", do: [{ show: "group", on: "group", look: "What Sales gives" }, { ring: "css:.gives", on: "sees", pad: 0 }] },
        { text: "Your list in Settings is shorter too. Approvers, for one, isn't on it.", do: [{ show: "menu", on: "list", look: "Activities" }] },
        { text: "If one of these must change, ask a Super Admin.", pause: 1, do: [{ show: "locked", on: "change", look: "css:.locked-one" }] },
      ],
      async record({ open, shot }) {
        const page = await section(open, shot, "finn", /^Access/, "Pick someone")
        await person(page, "Ben Demo")
        const locked = card(page, "access-group-super_admin")
        await mark(locked, "locked-one")
        await mark(locked.locator('[aria-label^="Locked"]'), "lock")
        await scrollTo(locked, 0.4)
        await shot(page, "locked")
        const free = card(page, "access-group-sales")
        await mark(free, "free-one")
        await scrollTo(free, 0.4)
        await shot(page, "open")
        await scrollTo(page.getByText("By group", { exact: true }), 0.3)
        await page.getByText("By group", { exact: true }).click()
        await page.waitForTimeout(700)
        await page.locator("main [role=combobox]").last().click()
        await page.waitForTimeout(400)
        await page.getByRole("option", { name: "Sales", exact: true }).click()
        await page.waitForTimeout(1200)
        await scrollTo(page.getByText("What Sales gives"), 0.35)
        await mark(page.locator("main .rounded-xl").filter({ hasText: "What Sales gives" }).last(), "gives")
        await shot(page, "group")
      },
    },
    "help-yearly-record-stopped": {
      number: "26.18",
      title: "The yearly record stopped partway. What do I do?",
      level: "tricky",
      action: { label: "Open Yearly record", to: "/settings?tab=yearly-record" },
      steps: [
        "In Settings, open Yearly record. Red words under the year tell you what stopped.",
        "Press Make yearly record again. It starts from the first file.",
        "The last finished record stays there, and you can still download it.",
        "History, at the bottom, shows every try.",
        "If the ready record lists PDFs that could not be made, open those records in the ERP and print them there.",
        "If it stops again, report it with the red bug button at the top.",
      ],
      lines: [
        { text: "You made the yearly record, but it says it stopped part way.", do: [{ show: "stopped" }, { ring: "css:.stopped", on: "stopped", pad: 6 }] },
        { text: "Nothing is lost. Your records are still in the ERP, and the last finished copy is still here.", do: [{ ring: "Download all", on: "copy", pad: 8 }] },
        { text: "Tap Make yearly record again.", do: [{ tap: "Make yearly record", then: "again", on: "Make", look: "css:.progress" }] },
        { text: "It starts from the first file. You can leave the page while it works.", do: [{ ring: "css:.progress", on: "first", pad: 6 }] },
        { text: "The history below shows every try. If it stops again, report it with the red bug button.", pause: 1, do: [{ show: "history", on: "history", look: "History" }, { ring: "css:.bug", on: "red", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await keeping(RECORD_TABLES, async () => {
          await noRecords()
          functions["yearly-record"] = () => ({ ok: true })
          try {
            await rpc("ivy", "yearly_record_start", { p_year: YEAR })
            await excelDone(10)
            await finishRecord(-9)
            await rpc("ivy", "yearly_record_start", { p_year: YEAR })
            await excelDone(4)
            await db(async (client) => {
              await client.query("update public.yearly_record_runs set started_at = $1, heartbeat_at = $1 where status = 'running'", [at(-1, 14)])
              await client.query("update public.yearly_record_events set created_at = $1 where created_at > now() - interval '10 minutes'", [at(-1, 14)])
            })
            const page = await open("ivy", "/settings?tab=yearly-record", "Stopped part way")
            const words = page.getByText(/Stopped part way/).first()
            await mark(words, "stopped")
            await shot(page, "stopped")
            await page.getByRole("button", { name: "Make yearly record" }).click()
            const progress = page.getByText(/^Making file/)
            await progress.waitFor()
            await mark(progress, "progress")
            await shot(page, "again")
            await db((client) => client.query("update public.yearly_record_events set created_at = $1::timestamptz + (created_at - now()) where created_at > now() - interval '10 minutes'", [at(-1, 16)]))
            await page.reload()
            await progress.waitFor()
            await page.waitForTimeout(900)
            await mark(page.locator("header button").filter({ has: page.locator("svg.lucide-bug") }), "bug")
            await scrollTo(page.getByText("History", { exact: true }), 0.4)
            await shot(page, "history")
          } finally {
            delete functions["yearly-record"]
          }
        })
      },
    },
  },
}
