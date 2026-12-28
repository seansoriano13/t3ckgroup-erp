import { button, scrollTo } from "../screen.mjs"
import { at, db, people, rpc, seed } from "../seed.mjs"

const log = { label: "Open Activity Log", to: "/super-admin/activity-log" }
const bugs = { label: "Open Bug Reports", to: "/bug-reports" }
const mark = (locator, name) => locator.evaluate((el, as) => el.classList.add(as), name)

/** Runs `work(run, id)` on the database without its triggers. */
const quiet = (work) =>
  db(async (client) => {
    const id = await people(client)
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    await work(async (sql, ...values) => (await client.query(sql, values)).rows, id)
    await client.query("commit")
  })

/** What was done to the sample tasks, in the words that the ERP writes. */
const history = () =>
  quiet(async (run, id) => {
    await run("delete from task_activity")
    for (const [who, title, type, content, ago, hour, minute] of [
      ["ana", "Quotation for Sample Harbor", "COMMENT", "The client asked for one more size.", 0, 9, 20],
      ["ben", "Count the harness stock", "SYSTEM", "Ben Demo submitted task for review.", 1, 16, 5],
      ["hugo", "Visit to Sample Tower", "SYSTEM", "Hugo Demo changed the priority from LOW to HIGH.", 1, 14, 40],
      ["ana", "Visit to Sample Tower", "SYSTEM", "Ana Demo submitted task for review.", 1, 11, 15],
      ["hugo", "Weekly pipeline report", "COMMENT", "Please add the numbers for this week.", 2, 10, 30],
      ["ana", "Visit to Sample Tower", "COMMENT", "I will measure the roof in the morning.", 2, 8, 50],
      ["dan", "Compare two supplier quotes", "SYSTEM", "Dan Demo submitted task for review.", 4, 15, 10],
    ])
      await run("insert into task_activity (task_id, author_id, type, content, created_at) select id, $1, $2, $3, $4 from tasks where project_title = $5", id[who], type, content, at(-ago, hour, minute), title)
  })

/** The bug reports: `[key, who, words, days ago, hour, more]`, newest first, with the notes under each. */
const reports = (list) =>
  quiet(async (run, id) => {
    await run("delete from notifications")
    await run("delete from bug_report_notes")
    await run("delete from bug_reports")
    for (const { who, text, ago, page = "/", files = [], purged, resolved, notes = [] } of list) {
      const [{ id: report }] = await run(
        "insert into bug_reports (reporter_id, description, attachments, page_url, user_agent, app_version, environment, created_at, resolved_at, resolved_by, attachments_purged_at) values ($1, $2, $3, $4, $5, '1.114.0', 'production', $6, $7, $8, $9) returning id",
        id[who], text, JSON.stringify(files), page, "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
        at(-ago, 9, 40), resolved ? at(-resolved, 15) : null, resolved ? id.ivy : null, purged ? at(-purged, 9) : null,
      )
      for (const [author, body, days, hour] of notes) await run("insert into bug_report_notes (report_id, author_id, kind, body, created_at) values ($1, $2, $3, $4, $5)", report, id[author], ["resolved", "reopened"].includes(body) ? body : "note", ["resolved", "reopened"].includes(body) ? null : body, at(-days, hour))
    }
  })
const EXPORT = { who: "ana", text: "The Export button does nothing\nI pressed it three times in My Tasks, on my phone.", ago: 1, page: "/tasks" }
const CALENDAR = { who: "ben", text: "The Calendar opens on the wrong week", ago: 3, page: "/meetings", notes: [["ivy", "Which phone do you use?", 3, 13], ["ben", "An Android phone, from the warehouse.", 2, 9]] }
const PRINT = { who: "dan", text: "The printed slip cuts off the last line", ago: 12, page: "/purchasing/transmittals", resolved: 10, notes: [["ivy", "Fixed. Can you print it again?", 10, 14], ["ivy", "resolved", 10, 15], ["dan", "It happened again today, on a long slip.", 1, 10]] }
const OLD = { who: "ella", text: "The report took a long time to open\nI added two pictures of the screen.", ago: 400, page: "/finance", purged: 20, resolved: 396, notes: [["ivy", "Fixed. It opens much faster now.", 396, 14], ["ivy", "resolved", 396, 15]] }

const PAGES = [["Dashboard", 5], ["My Tasks", 6], ["Calendar", 3], ["Chat", 4], ["Group Tasks", 2], ["My Requests", 1], ["Release Notes", 1]]
/** How often each person comes, out of ten working days; Leo has not come for a while. */
const COMES = { ana: 10, hugo: 9, dan: 9, cara: 8, finn: 8, ella: 8, ivy: 9, ben: 5, gina: 3 }
/** Two months of page visits by the made-up people. */
const visits = () =>
  quiet(async (run, id) => {
    await run("delete from page_visits")
    for (let ago = 62; ago >= 0; ago--) {
      const day = at(-ago)
      if ([0, 6].includes(new Date(day).getUTCDay())) continue
      for (const [n, [who, comes]] of Object.entries(COMES).entries()) {
        if (ago && (ago * 7 + n * 3) % 10 >= comes - (ago > 30 ? 2 : 0)) continue
        for (const [p, [page, times]] of PAGES.entries())
          if ((ago + n + p) % 7 < times + 1) await run("insert into page_visits (person_id, page, day, visits, first_at, last_at) values ($1, $2, $3, $4, $5, $6)", id[who], page, day.slice(0, 10), 1 + ((ago + n + p) % times), at(-ago, 8, 10 + n), at(-ago, 9 + (n % 3), 5 + n * 5))
      }
    }
    await run("insert into page_visits (person_id, page, day, visits, first_at, last_at) values ($1, 'My Tasks', $2, 1, $3, $3)", id.leo, at(-41).slice(0, 10), at(-41, 10, 15))
  })

/** Who watched which video, how far (in tenths) and from where. */
const watches = () =>
  quiet(async (run, id) => {
    for (const table of ["release_reel_views", "release_reel_offers", "release_reel_comments", "release_reel_saves", "release_reel_shares"]) await run(`delete from ${table}`)
    const view = (who, reel, tenths, ago, source, hour) =>
      run("insert into release_reel_views (id, employee_id, reel_id, source, started_at, last_at, seconds, parts, finished, sound) values (gen_random_uuid(), $1, $2, $3, $4, $4, $5, $6, $7, $8)", id[who], reel, source, at(-ago, hour, 12), tenths * 3, 2 ** tenths - 1, tenths === 10, tenths > 3)
    for (const [i, who] of ["ana", "hugo", "ben", "cara", "dan", "finn", "ivy"].entries()) {
      await view(who, "facilities-report", [10, 10, 4, 10, 7, 10, 10][i], 1 + (i % 5), ["whats_new", "whats_new", "dashboard", "release_notes"][i % 4], 9 + (i % 4))
      if (i < 5) await view(who, "needs-me-today", [10, 3, 6, 10, 2][i], 2 + (i % 4), ["dashboard", "release_notes", "next"][i % 3], 10 + (i % 3))
      if (i < 6) await view(who, "help-file-sil", [10, 10, 5, 10, 8, 10][i], 1 + (i % 4), ["help", "page_help"][i % 2], 9 + i)
      if (i < 3) await view(who, "help-file-offset", [10, 4, 10][i], 3 + i, "page_help", 13 + i)
      await run("insert into release_reel_offers (employee_id, reel_id, place, watched_at) values ($1, 'facilities-report', 'whats_new', $2), ($1, 'facilities-report', 'dashboard', $3)", id[who], i < 4 ? at(-1) : null, i % 3 ? null : at(-1))
    }
  })

/**
 * Keeps a screen as it stands: windows sized by the screen keep the size that they have now, and a row that was moved
 * sideways stays moved, which a recording forgets.
 */
async function asItStands(page, work) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("[class*='vh']")) {
      const { maxHeight } = getComputedStyle(el)
      if (/max-h-\S*vh/.test(el.className) && maxHeight.endsWith("px")) el.style.maxHeight = maxHeight
      if (/(^|[\s:])h-\S*vh/.test(el.className)) el.style.height = `${el.offsetHeight}px`
    }
    for (const menu of document.querySelectorAll(".popover-enter")) menu.style.boxShadow = "0 0 0 1px rgba(0,0,0,.14), 0 14px 34px rgba(0,0,0,.28)"
    const back = []
    for (const strip of document.querySelectorAll("*")) {
      const by = strip.scrollLeft
      const first = by > 0 && strip.firstElementChild
      if (!first) continue
      back.push([strip, "scrollLeft", by], [first.style, "marginLeft", first.style.marginLeft])
      const own = parseFloat(getComputedStyle(first).marginLeft) || 0
      strip.scrollLeft = 0
      first.style.marginLeft = `${own - by}px`
    }
    window.stripsBack = () => back.reverse().forEach(([thing, key, was]) => (thing[key] = was))
  })
  await work()
  await page.evaluate(() => window.stripsBack())
}
const finished = (tutorials) =>
  Object.fromEntries(Object.entries(tutorials).map(([key, { record, ...rest }]) => [key, { ...rest, record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => asItStands(page, () => shot(page, name)) }) }]))

const to = async (page, target, place = 0.1) => {
  await scrollTo(target, place)
  await page.waitForTimeout(500)
}
/** The Activity Log on one of its tabs. */
const tab = async (page, name, ready) => {
  await page.getByRole("tab", { name, exact: true }).or(page.getByRole("button", { name, exact: true })).first().click()
  await page.getByText(ready).first().waitFor()
  await page.waitForTimeout(1500)
}

export { asItStands, button, history, mark, reports, rpc, tab, to, visits, watches, EXPORT, CALENDAR, PRINT, OLD, log, bugs }
export default {
  seed,
  tutorials: finished({
  }),
}
