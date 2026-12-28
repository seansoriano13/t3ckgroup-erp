import { inWindow, saved, scrollTo } from "../screen.mjs"
import { at, db, people, rpc, seed } from "../seed.mjs"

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
  await page.getByText(/^Choose a(nother)? person$/).click()
  await page.waitForTimeout(600)
  await choose(page, name)
}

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
        "Sign-off lists shows what they can approve. Below it is every change made to their access.",
      ],
      lines: [
        { text: "For HR and Super Admins. What can Dan open in the ERP? Go to Settings, and pick Access from the list.", do: reach("Access*", "access") },
        { text: "Choose a person, and pick the name.", do: [{ tap: "Choose a person", then: "names", on: "Choose", look: "Dan Demo" }, { tap: "Dan Demo", then: "dan", on: "pick", look: "Dan Demo's*" }] },
        { text: "The switches that are on are the groups Dan is in.", do: [{ show: "groups", on: "on", look: "css:.in-group" }, { ring: "css:.in-group", on: "groups", pad: 4 }] },
        { text: "This list says what Dan can open, and which group gives it.", do: [{ show: "rights", on: "list", look: "What they can open" }, { ring: "Full access · from Purchasing", on: "group", pad: 6 }] },
        { text: "Below that is what Dan can approve, and every change to Dan's access.", pause: 1, do: [{ show: "signoff", on: "approve", look: "Sign-off lists" }, { show: "changes", on: "change", look: "Their access history" }] },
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
          await shot(page, "on")
          await scrollTo(card(page, "access-rights"), 0.25)
          await shot(page, "rights")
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
        { text: "In Access, tap By group, then New group.", do: [{ tap: "By group", then: "bygroup", on: "By" }, { tap: "New group", then: "form", how: "up", on: "New" }] },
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
        { text: "And if someone is in two groups, the higher level counts.", pause: 1, do: [{ show: "both", on: "two", look: "css:.rights" }, { ring: "css:.sales-right", on: "higher", pad: 0 }] },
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
          await scrollTo(rights, 0.3)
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
  },
}
