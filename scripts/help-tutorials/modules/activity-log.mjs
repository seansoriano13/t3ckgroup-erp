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
    for (const { who, text, ago, page = "/", files = [], purged, resolved, notes = [], version = "1.112.0" } of list) {
      const [{ id: report }] = await run(
        "insert into bug_reports (reporter_id, description, attachments, page_url, user_agent, app_version, environment, created_at, resolved_at, resolved_by, attachments_purged_at) values ($1, $2, $3, $4, $5, $10, 'production', $6, $7, $8, $9) returning id",
        id[who], text, JSON.stringify(files), page, "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
        at(-ago, 9, 40), resolved ? at(-resolved, 15) : null, resolved ? id.ivy : null, purged ? at(-purged, 9) : null, version,
      )
      for (const [author, body, days, hour] of notes) await run("insert into bug_report_notes (report_id, author_id, kind, body, created_at) values ($1, $2, $3, $4, $5)", report, id[author], ["resolved", "reopened"].includes(body) ? body : "note", ["resolved", "reopened"].includes(body) ? null : body, at(-days, hour))
    }
  })
const EXPORT = { who: "ana", text: "The Export button does nothing\nI pressed it three times in My Tasks, on my phone.", ago: 1, page: "/tasks" }
const CALENDAR = { who: "ben", text: "The Calendar opens on the wrong week", ago: 3, page: "/meetings", notes: [["ivy", "Which phone do you use?", 3, 13], ["ben", "An Android phone, from the warehouse.", 2, 9]] }
const PRINT = { version: "1.88.3", who: "dan", text: "The printed slip cuts off the last line", ago: 12, page: "/purchasing/transmittals", resolved: 10, notes: [["ivy", "Fixed. Can you print it again?", 10, 14], ["ivy", "resolved", 10, 15], ["dan", "It happened again today, on a long slip.", 1, 10]] }
const OLD = { version: "1.20.0", who: "ella", text: "The report took a long time to open\nI added two pictures of the screen.", ago: 400, page: "/finance", purged: 20, resolved: 396, notes: [["ivy", "Fixed. It opens much faster now.", 396, 14], ["ivy", "resolved", 396, 15]] }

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
      if (i < 6) await view(who, "help-sign-in", [10, 10, 5, 10, 8, 10][i], 1 + (i % 4), ["help", "page_help"][i % 2], 9 + i)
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
/** Goes to one of the Activity Log's tabs, which are a list on a phone. `listed` runs while the list is open. */
const tab = async (page, name, ready, listed) => {
  await page.getByLabel("Section").first().click()
  const pick = page.getByRole("option", { name, exact: true })
  await pick.waitFor()
  await page.waitForTimeout(500)
  await mark(pick, `pick-${name.toLowerCase()}`)
  await listed?.()
  await pick.click()
  await page.getByText(ready).first().waitFor()
  await page.waitForTimeout(1800)
}
/** Ivy on the Usage tab. With `shot`, the way there is kept too. */
const usage = async (open, shot) => {
  const page = await open("ivy", "/super-admin/activity-log", /changed the priority/)
  await mark(page.getByLabel("Section").first(), "the-tabs")
  await shot?.(page, "log")
  await tab(page, "Usage", "Active people", () => shot?.(page, "menu"))
  await mark(page.getByText("Active people", { exact: true }).first().locator("xpath=.."), "the-figure")
  await mark(page.getByLabel("From", { exact: true }).locator("xpath=ancestor::div[contains(@class,'space-y-2')][1]"), "the-days")
  return page
}
/** Opens a report from the list, and gives its window. */
const openReport = async (page, words) => {
  await page.getByText(words).first().click()
  const sheet = page.locator("[role=dialog]").last()
  await sheet.getByLabel("Note").waitFor()
  await page.waitForTimeout(1200)
  return sheet
}

export { asItStands, button, history, mark, reports, rpc, tab, to, visits, watches, EXPORT, CALENDAR, PRINT, OLD, log, bugs }
export default {
  seed,
  tutorials: finished({
    "help-activity-log-who": {
      number: "28.1",
      title: "Who changed this, and when?",
      level: "basic",
      action: log,
      steps: [
        "Open Activity Log. Super Admins see every tab, and HR sees HR Logs.",
        "Pick the kind of log: Task Logs, Group Task Logs, SOR Logs, System Logs or HR Logs.",
        "Type a word in the search box. You can also pick a person under Actor, or the days under Filters.",
        "Each line says when it happened, what was done and who did it.",
        "In Task Logs, press the bold line to open that task.",
      ],
      lines: [
        { text: "Something was changed on a task. Who did it? Look in the Activity Log.", do: [{ show: "list" }] },
        { text: "Pick the kind of log on top. Then type a word from the task in the search box.", do: [{ ring: "css:.the-tabs", on: "kind", pad: 4 }, { show: "found", on: "type", look: "css:.the-search" }, { ring: "css:.the-search", on: "search", pad: 4 }] },
        { text: "Each line tells you what was done, when, and by whom.", do: [{ ring: "css:.the-change", on: "line", pad: 2 }] },
        { text: "Here, Hugo changed the priority from low to high.", do: [{ ring: "Hugo Demo changed*", on: "Hugo", pad: 6 }] },
        { text: "Tap the bold line to open the task itself.", pause: 1, do: [{ ring: "css:.the-name", on: "bold", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await history()
        const page = await open("ivy", "/super-admin/activity-log", /changed the priority/)
        await mark(page.getByLabel("Section").first(), "the-tabs")
        await shot(page, "list")
        const box = page.getByPlaceholder("Search content or task description")
        await box.evaluate((el) => (el.parentElement.tagName === "LABEL" || el.parentElement.className.includes("relative") ? el.parentElement : el).classList.add("the-search"))
        await box.fill("roof")
        await page.waitForTimeout(2500)
        const row = page.locator("tr", { hasText: "changed the priority" }).first()
        await mark(row, "the-change")
        await mark(row.getByRole("button").first(), "the-name")
        await shot(page, "found")
      },
    },
    "help-answer-bug": {
      number: "28.2",
      title: "How do I answer a bug report?",
      level: "basic",
      action: bugs,
      steps: [
        "Open Bug Reports. People with Bug Reports access and Super Admins see every report.",
        "Press a report to read it. Its files, the page and the browser are there too.",
        "Write a note and press Send note. The person who sent the report gets a notice.",
        "When it's fixed, press Mark resolved.",
        "Mark resolved sends no notice, so write that it's fixed in a note.",
      ],
      lines: [
        { text: "When someone reports a bug, it waits for you under Open.", do: [{ show: "list" }, { ring: "css:.the-bug", on: "waits", pad: 2 }] },
        { text: "Tap it to read what went wrong. It also says which page and which browser it was.", do: [{ tap: "The Export button does nothing", then: "bug", how: "side", on: "Tap" }, { ring: "css:.the-facts", on: "page", pad: 4 }] },
        { text: "Write back, and tap Send note. Ana gets a notice.", do: [{ show: "typed", on: "Write", look: "css:.the-box" }, { tap: "Send note", then: "sent", on: "Send", look: "css:.the-note" }] },
        { text: "Is it fixed? Then tap Mark resolved.", do: [{ tap: "Mark resolved", then: "resolved", on: "Mark" }, { ring: "Resolved", on: "resolved", pad: 6 }] },
        { text: "That button sends no notice, so say it in a note as well.", pause: 1, do: [{ ring: "css:.the-note", on: "note", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await reports([EXPORT, CALENDAR, PRINT])
        const page = await open("ivy", "/bug-reports", "The Export button")
        await mark(page.locator("tr", { hasText: "The Export button" }).first(), "the-bug")
        await shot(page, "list")
        const sheet = await openReport(page, "The Export button")
        await mark(sheet.locator("dl").first(), "the-facts")
        await shot(page, "bug")
        const box = sheet.getByLabel("Note")
        await mark(box, "the-box")
        const words = "Fixed, thank you. Can you try it again?"
        await box.fill(words)
        await shot(page, "typed")
        await sheet.getByRole("button", { name: "Send note" }).click()
        await sheet.locator("li", { hasText: words }).first().waitFor()
        await page.waitForTimeout(1200)
        await mark(sheet.locator("li", { hasText: words }).last(), "the-note")
        await shot(page, "sent")
        await sheet.getByRole("button", { name: "Mark resolved" }).click()
        await sheet.getByText(/marked this resolved/).waitFor()
        await page.waitForTimeout(1200)
        await mark(sheet.locator("li", { hasText: words }).last(), "the-note")
        await shot(page, "resolved")
      },
    },
    "help-reopen-bug": {
      number: "28.5",
      title: "The bug came back. How do I reopen its report?",
      level: "tricky",
      action: bugs,
      steps: [
        "In Bug Reports, press Resolved and open the report.",
        "Press Reopen. The report goes back under Open, with all its notes.",
        "Reopen sends no notice, so write a note if the sender should know.",
        "Only Super Admins and people with Bug Reports access can reopen a report.",
        "Did you send the report yourself? Write a reply in it, and IT gets a notice.",
      ],
      lines: [
        { text: "This bug was fixed, but now Dan writes that it happened again.", do: [{ show: "bug" }, { ring: "css:.dans-note", on: "Dan", pad: 6 }] },
        { text: "A reply doesn't reopen a report. It's still under Resolved.", do: [{ show: "list", how: "down", on: "still" }, { ring: "css:.the-bug", on: "Resolved", pad: 2 }] },
        { text: "So open it, and tap Reopen.", do: [{ tap: "The printed slip cuts off the last line", then: "bug", how: "side", on: "open" }, { tap: "Reopen", then: "again", on: "Reopen" }] },
        { text: "Now it's open again, with everything that was written before.", do: [{ ring: "Open", on: "open", pad: 6 }] },
        { text: "Dan gets no notice of that, so write a note too.", pause: 1, do: [{ ring: "css:.the-box", on: "write", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await reports([EXPORT, CALENDAR, PRINT])
        const page = await open("ivy", "/bug-reports", "The Export button")
        await page.getByRole("tab", { name: /^Resolved/ }).or(page.getByRole("button", { name: /^Resolved/ })).first().click()
        await page.getByText("The printed slip").first().waitFor()
        await page.waitForTimeout(700)
        await mark(page.locator("tr", { hasText: "The printed slip" }).first(), "the-bug")
        await shot(page, "list")
        const sheet = await openReport(page, "The printed slip")
        await mark(sheet.locator("li", { hasText: "It happened again" }).last(), "dans-note")
        await shot(page, "bug")
        await sheet.getByRole("button", { name: "Reopen" }).click()
        await sheet.getByText(/reopened this/).waitFor()
        await page.waitForTimeout(1200)
        await mark(sheet.getByLabel("Note"), "the-box")
        await shot(page, "again")
      },
    },
    "help-bug-files-gone": {
      number: "28.7",
      title: "Where did the files of a bug report go?",
      level: "tricky",
      action: bugs,
      steps: [
        "The files of a bug report are deleted a year after it was sent.",
        "The report then says: Files deleted after a year.",
        "The words, the notes and the dates stay.",
        "They can't be brought back. If you still need a file, save it before the year is over.",
      ],
      lines: [
        { text: "This old bug report had two pictures, and now they're gone.", do: [{ show: "bug" }, { ring: "Files deleted after a year.", on: "gone", pad: 6 }] },
        { text: "That's how it should be. Files are deleted a year after the report was sent.", do: [] },
        { text: "What was written stays: the report itself, and every note under it.", do: [{ ring: "css:.the-words", on: "report", pad: 6 }, { ring: "css:.the-note", on: "note", pad: 6 }] },
        { text: "Deleted files can't come back. So if you still need one, save it before the year is over.", pause: 1, do: [{ show: "list", how: "down", on: "save" }, { ring: "Everything employees reported*", on: "year", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await reports([EXPORT, CALENDAR, PRINT, OLD])
        const page = await open("ivy", "/bug-reports", "The Export button")
        await page.getByRole("tab", { name: /^All/ }).or(page.getByRole("button", { name: /^All/ })).first().click()
        await page.getByText("The report took a long time").first().waitFor()
        await page.waitForTimeout(700)
        await shot(page, "list")
        const sheet = await openReport(page, "The report took a long time")
        await mark(sheet.locator("ol p", { hasText: "I added two pictures" }).first(), "the-words")
        await mark(sheet.locator("li", { hasText: "It opens much faster" }).last(), "the-note")
        await shot(page, "bug")
      },
    },
    "help-usage": {
      number: "28.3",
      title: "How much is the ERP used?",
      level: "everyday",
      action: log,
      steps: [
        "Open Activity Log and pick Usage. Only Super Admins see it.",
        "Pick the days: the last 7 to 90 days, or your own dates.",
        "Active people counts everyone who opened at least one page in those days.",
        "Up or Down compares it with the same number of days before.",
        "Further down are the most used pages, each department, and who used the app. The person who was online last comes first. On a computer, you also see when that was.",
      ],
      lines: [
        { text: "Do people really use the ERP? In the Activity Log, pick Usage.", do: [{ show: "log" }, { tap: "css:.the-tabs", then: "menu", on: "Log" }, { tap: "css:.pick-usage", then: "usage", how: "side", on: "Usage" }] },
        { text: "Active people are all who opened a page in these days.", do: [{ ring: "css:.the-figure", on: "people", pad: 6 }] },
        { text: "You can pick other days here, up to ninety.", do: [{ ring: "css:.the-days", on: "days", pad: 6 }] },
        { text: "Scroll down to see which pages are used the most.", do: [{ show: "pages", how: "up", on: "down" }] },
        { text: "Near the end is every person, and how many days they came. Whoever was online last comes first.", pause: 1, do: [{ show: "people", how: "up", on: "end" }, { ring: "css:.the-person", on: "days", pad: 0 }] },
      ],
      async record({ open, shot }) {
        await history()
        await visits()
        const page = await usage(open, shot)
        await shot(page, "usage")
        await to(page, page.getByText("Most used pages", { exact: true }).first(), 0.08)
        await shot(page, "pages")
        const person = page.locator("tr:has(td)", { hasText: "Gina Demo" }).last()
        await to(page, page.getByText("Who used the app", { exact: true }).first(), 0.08)
        await mark(person, "the-person")
        await shot(page, "people")
      },
    },
    "help-who-watches": {
      number: "28.4",
      title: "Who watches the reels and the help videos?",
      level: "everyday",
      action: log,
      steps: [
        "Open Activity Log and pick Reels. Only Super Admins see it.",
        "Pick Release reels or Help videos, and the days.",
        "Each reel has a line: how many people opened it, and how many watched to the end.",
        "Where people stop shows the moment when they leave.",
        "Under Who watched, pick Has not watched any to see who hasn't started yet.",
      ],
      lines: [
        { text: "Do people watch these videos? In the Activity Log, pick Reels.", do: [{ show: "log" }, { tap: "css:.the-tabs", then: "menu", on: "Log" }, { tap: "css:.pick-reels", then: "reels", how: "side", on: "Reels" }] },
        { text: "On top is how many people watched one, and how many got to the end.", do: [{ ring: "css:.the-figure", on: "people", pad: 6 }, { ring: "css:.the-end", on: "end", pad: 6 }] },
        { text: "Tap Help videos to count only those.", do: [{ tap: "Help videos", then: "help", on: "Help" }] },
        { text: "Every video has its own numbers.", do: [{ show: "each", how: "up", on: "video", look: "css:.the-video" }, { ring: "css:.the-video", on: "own", pad: 0 }] },
        { text: "And at Who watched, pick Has not watched any. Those people may need a little push.", pause: 1, do: [{ show: "who", how: "up", on: "Who", look: "css:.the-pick" }, { show: "none", on: "Has", look: "css:.the-pick" }, { ring: "css:.the-pick", on: "any", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await history()
        await watches()
        const page = await open("ivy", "/super-admin/activity-log", /changed the priority/)
        await mark(page.getByLabel("Section").first(), "the-tabs")
        await shot(page, "log")
        await tab(page, "Reels", "People who watched a reel", () => shot(page, "menu"))
        await mark(page.getByText("People who watched a reel").first().locator("xpath=.."), "the-figure")
        await mark(page.getByText("Watched to the end", { exact: true }).first().locator("xpath=.."), "the-end")
        await shot(page, "reels")
        await page.getByText("Help videos", { exact: true }).first().click()
        await page.getByText("People who watched a help video").first().waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "help")
        await to(page, page.getByText("Each help video", { exact: true }).first(), 0.08)
        const video = page.locator("tr:has(td)", { hasText: "How do I sign in?" }).first()
        await mark(video, "the-video")
        await to(page, video, 0.35)
        await shot(page, "each")
        await to(page, page.getByText("Who watched", { exact: true }).first(), 0.08)
        await page.waitForTimeout(1200)
        await to(page, page.getByText("Who watched", { exact: true }).first(), 0.08)
        await mark(page.getByText(/^Everyone \(/).first().locator("xpath=ancestor-or-self::button[1]"), "the-pick")
        await shot(page, "who")
        await page.getByText(/^Everyone \(/).first().click()
        await page.getByText(/^Has not watched any/).last().click()
        await page.waitForTimeout(900)
        await to(page, page.getByText("Who watched", { exact: true }).first(), 0.08)
        await mark(page.getByText(/^Has not watched any/).first().locator("xpath=ancestor-or-self::button[1]"), "the-pick")
        await shot(page, "none")
      },
    },
    "help-usage-counts": {
      number: "28.6",
      title: "Does Usage see what people type?",
      level: "tricky",
      action: log,
      steps: [
        "No. Usage only counts which pages are opened: the page, the person, the day and how many times.",
        "It doesn't keep what people type or search, or which record they open.",
        "Actions per module counts how many things were done in each part of the ERP, not what they were.",
        "The page counts are deleted after 90 days.",
        "Only Super Admins can see Usage.",
      ],
      lines: [
        { text: "Does Usage read what you type? No. It only counts which pages people open.", do: [{ show: "usage" }, { show: "pages", how: "up", on: "pages" }] },
        { text: "It keeps four things: the page, the person, the day, and how many times.", do: [{ rows: [["Page", "Like My Tasks or Calendar"], ["Person", "Who opened it"], ["Day", "And the last time that day"], ["Times", "How often it was opened"]], says: ["page", "person", "day", "times"], on: "page" }] },
        { text: "So it knows that you opened My Tasks, but not which task, and not what you wrote.", do: [{ show: "table", on: "opened", look: "css:.my-tasks" }, { ring: "css:.my-tasks", on: "Tasks", pad: 2 }] },
        { text: "These counts are deleted after ninety days, and only Super Admins see them.", pause: 1, do: [{ show: "usage", how: "down", on: "deleted" }, { ring: "css:.the-days", on: "ninety", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await history()
        await visits()
        const page = await usage(open)
        await shot(page, "usage")
        await to(page, page.getByText("Most used pages", { exact: true }).first(), 0.08)
        await shot(page, "pages")
        const show = page.getByRole("button", { name: /^Show all \d+ pages/ })
        await show.click()
        await page.waitForTimeout(700)
        const row = page.locator("#usage-pages-table tr", { hasText: "My Tasks" }).first()
        await to(page, row, 0.35)
        await mark(row, "my-tasks")
        await shot(page, "table")
      },
    },
  }),
}
