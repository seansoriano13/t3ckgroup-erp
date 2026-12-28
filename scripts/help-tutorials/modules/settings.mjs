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
  },
}
