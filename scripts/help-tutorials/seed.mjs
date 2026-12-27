/**
 * A small working week for the made-up people (scripts/release-reels/cast.mjs), so every tutorial finds
 * the same screens. It empties what it fills first, and runs on the LOCAL database only.
 */
import { CAST, DEMO_PASSWORD, LOCAL_API, assertOnlyDemoPeople, db, demoEmail } from "../release-reels/cast.mjs"
import { readChangelogVersion } from "../release-reels/version.mjs"

export { db }
const API = LOCAL_API

/** The time in Manila, `days` from today at `hour`. */
export const at = (days, hour = 9, minute = 0) => {
  const day = new Date(Date.now() + 8 * 36e5 + days * 864e5).toISOString().slice(0, 10)
  return `${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+08:00`
}
/** The next working day, `n` of them from today. */
export const workday = (n) => {
  let days = 0
  for (let left = n; left > 0; ) {
    days += 1
    if (new Date(Date.now() + 8 * 36e5 + days * 864e5).getUTCDay() % 7 !== 0 && new Date(Date.now() + 8 * 36e5 + days * 864e5).getUTCDay() !== 6) left -= 1
  }
  return days
}

export const people = async (client) => Object.fromEntries((await client.query("select id, split_part(email, '@', 1) as who from public.employees where email like '%@demo.local'")).rows.map((r) => [r.who, r.id]))

const sessions = new Map()
/** Does something through the ERP's own server, as one of the made-up people. */
export async function as(who, method, path, body) {
  const headers = { apikey: process.env.VITE_SUPABASE_ANON_KEY, "content-type": "application/json", prefer: "return=representation" }
  if (!sessions.has(who)) {
    const response = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers, body: JSON.stringify({ email: demoEmail(who), password: DEMO_PASSWORD }) })
    sessions.set(who, (await response.json()).access_token)
  }
  const response = await fetch(`${API}/rest/v1/${path}`, { method, headers: { ...headers, authorization: `Bearer ${sessions.get(who)}` }, body: body && JSON.stringify(body) })
  const text = await response.text()
  if (!response.ok) throw new Error(`${path}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}
export const rpc = (who, name, args = {}) => as(who, "POST", `rpc/${name}`, args)

const EMPTIED = `approval_answers approvals committee_task_activity committee_task_references committee_task_logs committee_task_members committee_tasks
  task_activity tasks notifications meeting_request_participants meeting_request_days meeting_request_events meeting_requests activity_series activity_templates
  sil_leaves lwop_leaves offset_leaves overtime_requests undertime_requests memo_acknowledgements memo_version_edits memo_versions memos memo_number_counters
  release_reel_comments release_reel_saves release_reel_shares release_reel_views release_reel_offers
  facility_report_people facility_reports facility_events facility_area_days facility_jobs`.split(/\s+/)

const TASKS = [
  // who, title, what, category, status, ended this many days ago, grade, checked by HR
  ["ana", "Quotation for Sample Harbor", "Prepare the quotation and send it to the client.", "S-QUOTE", "INCOMPLETE", 0],
  ["ana", "Call the sample client back", "They asked about the delivery date.", "S-CALL", "INCOMPLETE", 0],
  ["ana", "Visit to Sample Tower", "Measured the roof and took pictures.", "S-VISIT", "AWAITING APPROVAL", 1],
  ["ana", "Weekly pipeline report", "Sent the report to the team.", "S-CALL", "NOT APPROVED", 2],
  ["ana", "Follow up with Sample Clinic", "Called about the quotation.", "S-CALL", "COMPLETED", 3, 4],
  ["ana", "Client visit in the north", "Showed the new harness to three clients.", "S-VISIT", "COMPLETED", 5, 5, true],
  ["ben", "Count the harness stock", "Counted every shelf.", "S-STOCK", "COMPLETED", 4, 4, true],
  ["dan", "Compare two supplier quotes", "Compared the price and the delivery date.", "S-BUY", "COMPLETED", 4, 5, true],
]
const HEAD = { SALES: "hugo", OPERATIONS: "cara", ADMIN: "ivy" }

export async function seed() {
  await assertOnlyDemoPeople()
  await db(async (client) => {
    const id = await people(client)
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    for (const table of EMPTIED) await client.query(`delete from public.${table}`)
    await client.query("delete from public.categories where category_id like 'S-%'")
    for (const [who, person] of Object.entries(CAST))
      await client.query(
        `update public.employees set name = $2, department = $3, sub_department = $4, sil_hours_balance = $5, offset_hours_balance = $6, avatar_path = null,
           dashboard_banner_path = null, dashboard_quote = null, hidden_nav_keys = '{}', last_seen_changelog_version = $7 where id = $1`,
        [id[who], person.name, person.department, person.sub ?? null, person.sil, person.offset ?? 0, readChangelogVersion()],
      )
    for (const row of [
      ["S-CALL", "Client follow-up", "SALES"], ["S-QUOTE", "Quotation", "SALES"], ["S-VISIT", "Client visit", "SALES"],
      ["S-STOCK", "Stock count", "OPERATIONS"], ["S-DEL", "Delivery", "OPERATIONS"], ["S-BUY", "Supplier follow-up", "OPERATIONS"], ["S-REC", "Records", "ADMIN"],
    ]) await client.query("insert into public.categories (category_id, description, department) values ($1, $2, $3)", row)

    for (const [who, title, what, category, status, ago, grade, checked] of TASKS) {
      const head = id[HEAD[CAST[who].department]]
      const done = ["COMPLETED", "NOT APPROVED"].includes(status)
      await client.query(
        `insert into public.tasks (logged_by, reported_to, category_id, project_title, task_description, priority, status, start_at, end_at, created_at, grade, evaluated_by, evaluated_at, hr_verified, remarks)
         values ($1, $2, $3, $4, $5, 'LOW', $6, $7, $8, $7, $9, $10, $11, $12, $13)`,
        [id[who], head, category, title, what, status, at(-ago, 9), status === "INCOMPLETE" ? null : at(-ago, 15), grade ?? 0, done ? head : null, done ? at(-ago, 17) : null, Boolean(checked), status === "NOT APPROVED" ? "Please add the numbers for this week." : ""],
      )
    }

    // Reels already seen, so their card does not stand on the Dashboard of a tutorial about something else
    for (const reel of ["holidays-in-leave", "facilities-report", "needs-me-today"])
      for (const who of Object.keys(CAST)) await client.query("insert into public.release_reel_offers (employee_id, reel_id, place, put_off_at) values ($1, $2, 'dashboard', now())", [id[who], reel])
    await client.query("commit")
  })
}

/** Notices for one person, newest first. */
export const notify = (who, notices) =>
  db(async (client) => {
    const id = await people(client)
    await client.query("delete from public.notifications where recipient_id = $1", [id[who]])
    for (const [i, [sender, type, title, message, read]] of notices.entries())
      await client.query("insert into public.notifications (recipient_id, sender_id, type, title, message, is_read, created_at) values ($1, $2, $3, $4, $5, $6, now() - $7 * interval '95 minutes')", [id[who], id[sender], type, title, message, Boolean(read), i + 0.1])
  })

/** Group Tasks the made-up people share. Gives back their ids by title. */
export const groupTasks = () =>
  db(async (client) => {
    const id = await people(client)
    const made = {}
    const list = (...items) => JSON.stringify(items.map((text) => ({ text, checked: false })))
    for (const [title, by, due, members] of [
      ["Prepare the client day", "hugo", 3, [["ana", "Invite the clients", list("Write the invitation", "Send it to five clients", "Confirm who is coming")], ["ben", "Set up the booth"]]],
      ["Year-end stock count", "cara", 6, [["ben", "Count the shelves"], ["ana", "Check the demo units"]]],
    ]) {
      const task = (await client.query("insert into public.committee_tasks (title, description, created_by, due_date, start_date, status) values ($1, 'Everyone does one part.', $2, $3, $4, 'ACTIVE') returning id", [title, id[by], at(due, 17), at(-2).slice(0, 10)])).rows[0].id
      made[title] = task
      for (const [who, what, checklist] of members)
        await client.query("insert into public.committee_task_members (committee_task_id, employee_id, task_description, role, checklist) values ($1, $2, $3, 'HELPER', $4)", [task, id[who], what, checklist ?? null])
    }
    await client.query("delete from public.notifications")
    return made
  })

/** What stands on the Calendar: a few Activities around today, in and out of the office. */
export const activities = () =>
  db(async (client) => {
    const id = await people(client)
    const room = (await client.query("select id from public.calendar_venues where name = 'Conference Room'")).rows[0].id
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    for (const [who, type, what, day, from, hours, others] of [
      ["ana", "MEETING", "Product demo for Sample Harbor", 2, 10, 1, ["hugo", "ben"]],
      ["hugo", "MEETING", "Weekly sales meeting", 1, 9, 1, ["ana"]],
      ["cara", "OPERATIONS_TASK", "Load the year-end deliveries", 2, 13, 3, ["ben"]],
      ["finn", "ADMIN_TASK", "Update the employee records", 3, 14, 2, []],
      ["ana", "MEETING", "Call with Sample Clinic", -5, 15, 1, []],
      ["ana", "ADMIN_TASK", "Prepare the client list", 3, 10, 2, []],
      ["cara", "MEETING", "Delivery plan for January", 4, 10, 1, ["ben", "dan"]],
    ]) {
      const venue = type === "MEETING"
      const request = (
        await client.query(
          `insert into public.meeting_requests (applicant_id, facilitator_id, venue_id, starts_at, ends_at, purpose, status, meeting_type, activity_type)
           values ($1, $1, $2, $3, $4, $5, 'APPROVED', $6, $7) returning id`,
          [id[who], venue ? room : null, at(day, from), at(day, from + hours), what, venue ? "ONSITE" : null, type],
        )
      ).rows[0].id
      await client.query("insert into public.meeting_request_days (request_id, starts_at, ends_at) values ($1, $2, $3)", [request, at(day, from), at(day, from + hours)])
      for (const other of others) await client.query("insert into public.meeting_request_participants (request_id, employee_id) values ($1, $2)", [request, id[other]])
    }
    await client.query("commit")
  })

/** A small one-page PDF with a few lines on it. */
export const pdf = (...lines) => {
  const text = lines.map((line, i) => `BT /F1 ${i ? 14 : 24} Tf 60 ${740 - i * 34} Td (${line}) Tj ET`).join("\n")
  const parts = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${text.length}>>stream\n${text}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
  let out = "%PDF-1.4\n"
  const starts = parts.map((part, i) => {
    const start = out.length
    out += `${i + 1} 0 obj${part}endobj\n`
    return start
  })
  const table = out.length
  out += `xref\n0 6\n0000000000 65535 f \n${starts.map((s) => `${String(s).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`
  return Buffer.from(out)
}

/** Puts a file in storage as one of the made-up people, and gives its place there. */
export async function upload(who, bucket, name, type, body) {
  await as(who, "GET", "employees?select=id&limit=1") // signs in
  const path = `${crypto.randomUUID()}-${name.replace(/[^\w.-]/g, "_")}`
  const response = await fetch(`${API}/storage/v1/object/${bucket}/${path}`, { method: "POST", headers: { apikey: process.env.VITE_SUPABASE_ANON_KEY, authorization: `Bearer ${sessions.get(who)}`, "content-type": type }, body })
  if (!response.ok) throw new Error(`${name}: ${await response.text()}`)
  return { path, url: `${API}/storage/v1/object/public/${bucket}/${path}` }
}

/** What the group of "Prepare the client day" said to each other, the last thing last. */
export const chat = async (task, messages) => {
  await db(async (client) => {
    const id = await people(client)
    await client.query("delete from public.committee_task_activity where task_id = $1", [task])
    for (const [i, [who, content, metadata]] of messages.entries())
      await client.query("insert into public.committee_task_activity (task_id, author_id, type, content, metadata, created_at) values ($1, $2, 'COMMENT', $3, $4, now() - $5 * interval '7 minutes')", [task, id[who], content, metadata ? JSON.stringify(metadata) : null, messages.length - i])
    await client.query("delete from public.notifications")
  })
}

/** Files leave for `who` through the form's own server call and, when asked, has the head and HR approve it on their screens. */
export async function leave(who, { day = 2, days = 1, reason = "Family errand", head = "hugo", kind = "Vacation Leave", from = "08:30", to = "17:30", table = "sil_leaves" } = {}) {
  const { id, category } = await db(async (client) => ({ id: await people(client), category: (await client.query("select id from public.hr_leave_categories where label = $1", [kind])).rows[0].id }))
  const group = crypto.randomUUID()
  for (let i = 0; i < days; i++)
    await as(who, "POST", table, { employee_id: id[who], date: at(day + i).slice(0, 10), hours: 8, start_time: from, end_time: to, reason, status: "PENDING", category_id: category, head_id: id[head], ...(days > 1 && { leave_group_id: group }) })
}
/** The head, then HR, press Approve on what `name` filed. */
export async function approveLeave(open, name, approvers = ["hugo", "finn"]) {
  for (const who of approvers) {
    const page = await open(who, "/approvals/all", name)
    await page.getByText(name).first().click()
    await page.waitForTimeout(1500)
    await page.locator("[role=dialog]").last().getByRole("button", { name: /^Approve/ }).last().click()
    await page.waitForTimeout(2500)
  }
}
/** Takes every time off and overtime request away, and gives the hours back. */
export const noRequests = () =>
  db(async (client) => {
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    for (const table of ["sil_leaves", "lwop_leaves", "offset_leaves", "overtime_requests", "undertime_requests", "approval_answers", "approvals", "notifications"]) await client.query(`delete from public.${table}`)
    const id = await people(client)
    for (const [who, person] of Object.entries(CAST)) await client.query("update public.employees set sil_hours_balance = $2, offset_hours_balance = $3 where id = $1", [id[who], person.sil, person.offset ?? 0])
    await client.query("commit")
  })

/** Logs a task through the ERP's own server, so its approvals start as they do for real. Gives back its id. */
export async function task(who, title, { words = "Checked the anchors with the engineer.", status = "AWAITING APPROVAL", head = "hugo", category = "S-VISIT", checklist } = {}) {
  const id = await db(people)
  const [made] = await as(who, "POST", "tasks", { logged_by: id[who], reported_to: id[head], category_id: category, project_title: title, task_description: words, priority: "LOW", status, start_at: at(0, 9), end_at: at(0, 10), checklist })
  return made.id
}
/** A checklist, `["Measure the roof", true]` for a ticked item. */
export const ticks = (...items) => items.map(([text, checked], i) => ({ id: `item-${i}`, text, checked: Boolean(checked) }))
/** Answers a task from the approvals list: `Grade` with a grade, `Verify`, or `Return` with a reason. Gives back that phone. */
export async function answer(open, who, title, press, { grade, words, before } = {}) {
  const page = await open(who, "/approvals/all", title)
  await page.getByText(title).first().click()
  await page.waitForTimeout(1500)
  if (grade) await page.getByRole("button", { name: String(grade), exact: true }).last().click()
  if (words) await page.locator("textarea").last().fill(words)
  await before?.(page)
  await page.getByRole("button", { name: new RegExp(`^${press}`) }).last().click()
  await page.waitForTimeout(2000)
  return page
}
/** Changes something behind the ERP's back, for a state nobody can press their way to on one phone: `put("tasks set held_at = now() where id = $1", [id])`. */
export const put = (set, values) =>
  db(async (client) => {
    await client.query("set session_replication_role = replica")
    await client.query(`update public.${set}`, values)
  })
/** Takes made-up rows away with nothing in their way: `remove("tasks where id = $1", [id])`. */
export const remove = (from, values) =>
  db(async (client) => {
    await client.query("set session_replication_role = replica")
    await client.query(`delete from public.${from}`, values)
  })
