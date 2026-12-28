import { button, inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, rpc, seed } from "../seed.mjs"
import { morning } from "./facilities.mjs"

const action = { label: "Open Facilities", to: "/facilities" }
const day = (days) => at(days).slice(0, 10)
/** Facilities of one person, on the screen. */
const facilities = async (open, who, words = "Reception", path = "/facilities") => {
  const page = await open(who, path, words)
  await page.waitForTimeout(900)
  return page
}
const openArea = async (page, name) => {
  await page.getByText(name).first().click()
  await inWindow(page).getByText("History", { exact: true }).waitFor()
  await page.waitForTimeout(900)
}
const areas = () => db(async (client) => Object.fromEntries((await client.query("select id, name from public.facility_areas where active")).rows.map((r) => [r.name, r.id])))
/** The history lines that go with rows written straight into the tables. */
const history = (client, from, to) =>
  client.query(
    `insert into public.facility_events (area_id, work_date, kind, actor_id, detail, created_at)
     select area_id, work_date, case status when 'clean' then 'ticked' else 'skipped' end, done_by,
            jsonb_build_object('from', 'not_yet', 'to', status, 'reason', skip_reason), done_at
       from public.facility_area_days where work_date between $1 and $2`,
    [from, to],
  )
/** The days before today: Reception is cleaned on each of them, yesterday two areas are missed. */
const earlier = () =>
  db(async (client) => {
    const id = await people(client)
    await client.query("set session_replication_role = replica")
    await client.query("update public.facility_areas set created_at = now() - interval '30 days'")
    for (const [back, names] of [[1, ["Sales office", "Reception", "Conference Room"]], [2, ["Reception"]], [3, ["Reception"]]])
      for (const [i, name] of names.entries())
        await client.query("insert into public.facility_area_days (area_id, work_date, status, done_by, done_at) select id, $2, 'clean', $3, $4 from public.facility_areas where name = $1 on conflict do nothing", [name, day(-back), id.gina, at(-back, 8, 5 + i * 14 + back * 3)])
    await history(client, day(-3), day(-1))
  })
/** What was just done happened at `hour` in the morning or afternoon, whatever time it is filmed. */
const during = async (page, hour, minute = 0) => {
  await db(async (client) => {
    await client.query("set session_replication_role = replica")
    for (const [table, column] of [["facility_area_days", "done_at"], ["facility_reports", "closed_at"], ["facility_report_people", "created_at"], ["facility_report_people", "taken_back_at"], ["facility_events", "created_at"], ["facility_jobs", "created_at"], ["tasks", "start_at"], ["tasks", "end_at"], ["tasks", "created_at"], ["task_activity", "created_at"]])
      await client.query(`update public.${table} set ${column} = $1::timestamptz + (${column} - (now() - interval '3 minutes')) / 20 where ${column} between now() - interval '3 minutes' and now() + interval '1 minute'`, [at(0, hour, minute)])
  })
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")))
  await page.waitForTimeout(1500)
}

/** A drawn picture of a clean floor, to attach. */
const cleanFloor = async (page) => {
  const paper = await page.context().browser().newPage({ viewport: { width: 900, height: 700 } })
  await paper.setContent(`<style>body{margin:0}</style><svg width="900" height="700"><rect width="900" height="700" fill="#dbe7ea"/>${Array.from({ length: 8 }, (_, i) => `<path d="M0 ${i * 110 - 20}h900M${i * 130 - 10} 0v700" stroke="#b5c8ce" stroke-width="6"/>`).join("")}<path d="M120 620L420 120h90L210 620zM560 640L760 300h40L600 640z" fill="#fff" opacity=".55"/></svg>`)
  const buffer = await paper.screenshot({ type: "jpeg", quality: 85 })
  await paper.context().close()
  return { name: "after.jpg", mimeType: "image/jpeg", buffer }
}

/** The same made-up morning for every video. */
const fresh = async () => {
  await seed()
  await morning()
  await db(async (client) => {
    await client.query("set session_replication_role = replica")
    await history(client, day(0), day(0))
    await client.query("insert into public.facility_events (area_id, work_date, kind, actor_id, detail, created_at) select r.area_id, $1, 'reported', p.employee_id, jsonb_build_object('note', p.note), p.created_at from public.facility_reports r join public.facility_report_people p on p.report_id = r.id", [day(0)])
  })
}

export default {
  seed: fresh,
  tutorials: {
    "help-clean-earlier": {
      number: "10.4",
      title: "Was it cleaned yesterday?",
      level: "everyday",
      action,
      steps: [
        "In Facilities, press the left arrow for the day before, or pick a date.",
        "Each area shows who cleaned it and when. Not cleaned means nobody ticked it that day.",
        "Press an area to see its history.",
        "Press Today to come back. Areas can't be ticked on an earlier day.",
      ],
      lines: [
        { text: "Was the reception cleaned yesterday? You can look it up.", do: [{ show: "today" }] },
        { text: "Tap the left arrow for the day before.", do: [{ tap: "css:main button:has(.lucide-chevron-left)", then: "yesterday", on: "arrow" }] },
        { text: "It shows who cleaned each area, and when.", do: [{ ring: "Reception", on: "each", up: 2, pad: 4 }] },
        { text: "Not cleaned means nobody ticked it that day.", do: [{ show: "missed", how: "down", on: "Not", look: "first:Not cleaned" }, { ring: "first:Not cleaned", on: "nobody", pad: 6 }] },
        { text: "Tap an area to read its history. And tap Today to come back.", pause: 1, do: [{ show: "area", how: "up", on: "area" }, { ring: "History", on: "history", up: 1, pad: 6 }, { show: "yesterday", how: "down", on: "Today" }, { ring: "Today", on: "back", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        await earlier()
        const page = await facilities(open, "ana")
        await shot(page, "today")
        await button(page, "Previous day").click()
        await page.waitForTimeout(1500)
        await shot(page, "yesterday")
        await scrollTo(page.getByText("Not cleaned", { exact: true }).last(), 0.5)
        await shot(page, "missed")
        await scrollTo(page.getByText("Reception").first(), 0.4)
        await openArea(page, "Reception")
        await shot(page, "area")
      },
    },
    "help-office-map": {
      number: "10.5",
      title: "How do I use the 3D office map?",
      level: "everyday",
      cover: 1,
      action,
      steps: [
        "In Facilities, press Map. On a PC, the map stands beside the list.",
        "Each room has the same mark as in the list: clean, not yet, or needs cleaning.",
        "Drag to turn it. Use plus and minus to come closer, and the round arrow to start over.",
        "Press a room to open it, like in the list.",
        "Pick another floor above the map, or see both together.",
      ],
      lines: [
        { text: "Not sure where a room is? Look at the map.", do: [{ show: "list" }] },
        { text: "In Facilities, tap Map. Each room shows if it's clean.", do: [{ tap: "Map", then: "map", on: "Map", look: "css:.office" }] },
        { text: "Drag to turn it. Plus and minus bring it closer, or farther away.", do: [{ show: "turned", on: "Drag", look: "css:.office" }, { ring: "css:.zooms", on: "Plus", pad: 4 }] },
        { text: "Pick the floor up here, or see both at once.", do: [{ tap: "Both floors", then: "both", on: "both", look: "css:.office" }] },
        { text: "Tap a room to open it. You can report it from there too.", pause: 1, do: [{ show: "map", on: "Tap", look: "css:.office" }, { tap: "css:.wet-room", then: "room", how: "up", on: "open" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "ana")
        await shot(page, "list")
        await page.getByText("Map", { exact: true }).click()
        await page.locator("canvas").waitFor()
        await page.waitForTimeout(6000)
        await page.getByRole("button", { name: "Zoom in" }).evaluate((el) => el.parentElement.classList.add("zooms"))
        // The whole map has to be on the screen, or its picture is cut and stretched
        const whole = () =>
          page.locator("canvas").evaluate((el) => {
            const frame = el.parentElement.parentElement
            frame.classList.add("office")
            // Its height follows the screen of whoever watches, unless it is written down
            frame.style.height = `${frame.offsetHeight}px`
            el.scrollIntoView({ block: "end" })
          })
        const room = page.locator('main button[aria-label^="Comfort rooms"]').first()
        await whole()
        await page.waitForTimeout(800)
        await room.evaluate((el) => el.classList.add("wet-room"))
        await shot(page, "map")
        const box = await page.locator("canvas").boundingBox()
        await page.mouse.move(box.x + 200, box.y + 300)
        await page.mouse.down()
        for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 200 - i * 9, box.y + 300)
        await page.mouse.up()
        await page.waitForTimeout(1500)
        await shot(page, "turned")
        await page.getByText("Both floors").click()
        await page.waitForTimeout(3500)
        await whole()
        await shot(page, "both")
        await page.getByText("1st floor").first().click()
        await page.waitForTimeout(2500)
        await room.click()
        await inWindow(page).getByText("History", { exact: true }).waitFor()
        await page.waitForTimeout(900)
        await shot(page, "room")
      },
    },
    "help-tick-clean": {
      number: "10.6",
      title: "Facilities staff: how do I mark an area clean?",
      level: "everyday",
      cover: 1,
      action,
      steps: [
        "Open Facilities on your phone. Press the round check beside the area when it's clean.",
        "Your name and the time are saved with it.",
        "If someone reported the area, open it. You can add an After photo before you press Mark clean, and they get a notice.",
        "The day's cleaning task writes itself from your ticks, so you don't log it in My Tasks.",
        "When every area is done or skipped, the task goes to your head. If not, it goes after midnight.",
      ],
      lines: [
        { text: "You finished cleaning a room. Mark it right there, on your phone.", do: [{ show: "list" }, { person: "Gina, facilities", on: "room" }] },
        { text: "Tap the round check beside it.", do: [{ tap: "css:button.tick-room", then: "ticked", on: "check", look: "Conference Room" }] },
        { text: "Your name and the time are saved.", do: [{ ring: "Conference Room", on: "name", up: 2, pad: 4 }] },
        { text: "Did someone report an area? Open it, and add a photo of how it looks now.", do: [{ ring: "Comfort rooms", on: "report", up: 2, pad: 4 }, { show: "report", how: "up", on: "Open", look: "Needs cleaning" }, { show: "photo", on: "photo", look: "After photo*" }] },
        { text: "Tap Mark clean. The person who reported it gets a notice.", do: [{ tap: "Mark clean", then: "closed", on: "Mark" }] },
        { text: "Your task for the day writes itself from these ticks.", pause: 1, do: [{ show: "task", how: "side", on: "task" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "gina")
        const tick = page.getByRole("button", { name: "Mark Conference Room clean" })
        await tick.evaluate((el) => el.classList.add("tick-room"))
        await shot(page, "list")
        await tick.click()
        await page.waitForTimeout(1800)
        await during(page, 10, 5)
        await shot(page, "ticked")
        await openArea(page, "Comfort rooms")
        await shot(page, "report")
        await inWindow(page).locator("input[type=file]").first().setInputFiles(await cleanFloor(page))
        await page.waitForTimeout(1200)
        await shot(page, "photo")
        await inWindow(page).getByText("Mark clean", { exact: true }).click()
        await page.waitForTimeout(2500)
        await during(page, 10, 30)
        await shot(page, "closed")
        const mine = await open("gina", "/tasks", /Cleaned:/)
        await mine.getByText(/Cleaned:/).last().click()
        await mine.waitForTimeout(1800)
        await shot(mine, "task")
      },
    },
    "help-extra-job": {
      number: "10.7",
      title: "Facilities staff: where do I write an errand?",
      level: "everyday",
      action,
      steps: [
        "In Facilities, go down to Extra jobs.",
        "Type what you did, like an errand or a repair, and press Add.",
        "It goes into your cleaning task for that day.",
        "Press the pencil to correct it, or the trash can to remove it. You can do that until your head grades the day.",
      ],
      lines: [
        { text: "You did more than clean today. Write that down too.", do: [{ show: "list" }, { person: "Gina, facilities", on: "today" }] },
        { text: "In Facilities, go down to Extra jobs.", do: [{ show: "jobs", how: "down", on: "down", look: "Extra jobs" }, { ring: "Extra jobs", on: "Extra", up: 1, pad: 6 }] },
        { text: "Type what you did, and tap Add.", do: [{ show: "typed", on: "Type", look: "Extra jobs" }, { tap: "Add", then: "added", on: "Add", look: "Bought soap*" }] },
        { text: "It's in your task for today, with your cleaning.", do: [{ ring: "Bought soap*", on: "today", up: 2, pad: 4 }] },
        { text: "A mistake? Tap the pencil to change it, or the trash can to remove it.", pause: 1, do: [{ ring: "css:main button:has(> .lucide-pencil)", on: "pencil", pad: 4 }, { ring: "css:main button:has(> .lucide-trash-2)", on: "trash", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "gina")
        await shot(page, "list")
        await scrollTo(page.getByText("Extra jobs", { exact: true }), 0.35)
        await shot(page, "jobs")
        await page.getByPlaceholder("Such as an errand").fill("Bought soap and tissue")
        await shot(page, "typed")
        await page.locator("main form button").last().click()
        await page.waitForTimeout(1800)
        await during(page, 14, 10)
        await scrollTo(page.getByText("Extra jobs", { exact: true }), 0.35)
        await shot(page, "added")
      },
    },
    "help-grade-cleaning": {
      number: "10.8",
      title: "Heads: how do I check the cleaning before I grade it?",
      level: "everyday",
      cover: 1,
      action: { label: "Open Task Approvals", to: "/approvals/tasks" },
      steps: [
        "The cleaning task is in Task Approvals, like any other task. Press it to open it. It lists what was cleaned, skipped and not done.",
        "Press See the day in Facilities to open that day.",
        "There you see each area with its time. Press an area for its history, with any report about it.",
        "Go back to the task, pick a grade, and press Approve.",
      ],
      lines: [
        { text: "The cleaning task of the day waits for your grade, in Task Approvals.", do: [{ show: "list" }, { person: "Cara, department head", on: "grade" }] },
        { text: "Open it. It says what was cleaned, and what was skipped.", do: [{ tap: "first:Cleaned: *", then: "task", how: "side", on: "Open", look: "Cleaned: *" }, { ring: "Cleaned: *", on: "cleaned", pad: 8 }] },
        { text: "To check it, tap See the day in Facilities.", do: [{ tap: "See the day in Facilities", then: "day", on: "See" }] },
        { text: "Here is every area, with the time. Tap one to see if anyone reported it.", do: [{ ring: "Reception", on: "every", up: 2, pad: 4 }, { show: "area", how: "up", on: "Tap", look: "Ben Demo reported*" }, { ring: "Ben Demo reported*", on: "reported", pad: 6 }] },
        { text: "Then go back to the task, pick a grade, and tap Approve.", pause: 1, do: [{ show: "grade", how: "side", on: "back", look: "Approve" }, { tap: "Approve", on: "Approve" }] },
      ],
      async record({ open, shot }) {
        await seed()
        await db(async (client) => {
          const id = await people(client)
          await client.query("set session_replication_role = replica")
          await client.query("update public.facility_areas set weekdays = null")
          await client.query("update public.facility_areas set created_at = now() - interval '30 days'")
          // An older graded task says who the head of the cleaning is
          await client.query("insert into public.tasks (logged_by, reported_to, category_id, task_description, priority, status, start_at, end_at, created_at, grade, evaluated_by) values ($1, $2, 'CLEAN UP', 'Cleaned: Reception.', 'LOW', 'COMPLETED', $3, $3, $3, 4, $2)", [id.gina, id.cara, at(-3, 10)])
        })
        const all = await areas()
        await rpc("ben", "facilities_report", { p_area: all["Comfort rooms"], p_note: "The floor is wet." })
        for (const [name, id] of Object.entries(all)) {
          if (name === "Stock room") await rpc("gina", "facilities_skip", { p_area: id, p_date: day(0), p_reason: "Locked for the stock count" })
          else await rpc("gina", "facilities_tick", { p_area: id, p_date: day(0) })
        }
        // All of it was yesterday: one area after the other through the morning, and the head looks today
        await db(async (client) => {
          await client.query("set session_replication_role = replica")
          await client.query("with n as (select area_id, row_number() over (order by a.floor, a.sort_order, a.name) i from public.facility_area_days d join public.facility_areas a on a.id = d.area_id) update public.facility_area_days d set work_date = $2, done_at = $1::timestamptz + n.i * interval '17 minutes' from n where n.area_id = d.area_id", [at(-1, 8, 40), day(-1)])
          await client.query("update public.facility_events e set work_date = $2, created_at = case when e.kind = 'reported' then $1 else d.done_at end from public.facility_area_days d where d.area_id = e.area_id", [at(-1, 8, 30), day(-1)])
          await client.query("update public.tasks set facility_date = $1, created_at = $2, start_at = $2, end_at = $3 where facility_date is not null", [day(-1), at(-1, 8, 57), at(-1, 11)])
          await client.query("update public.task_activity set created_at = $1", [at(-1, 11)])
        })
        const page = await open("cara", "/approvals/tasks", /Cleaned:/)
        await shot(page, "list")
        await page.getByText(/Cleaned:/).first().click()
        const link = page.getByText("See the day in Facilities")
        await link.waitFor()
        await page.waitForTimeout(1300)
        await scrollTo(link, 0.75)
        await shot(page, "task")
        await page.getByRole("radio", { name: /4/ }).or(page.getByRole("button", { name: /4/ })).last().click()
        await page.waitForTimeout(400)
        await shot(page, "grade")
        const there = await facilities(open, "cara", "Reception", `/facilities?date=${day(-1)}`)
        await shot(there, "day")
        await openArea(there, "Comfort rooms")
        await shot(there, "area")
      },
    },
    "help-same-report": {
      number: "10.9",
      title: "Someone already reported it. Do I report it again?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "An area has one report at a time. Yours joins the one that is there.",
        "Press the area, then Add to the report. Add a photo or a note if it helps.",
        "Facilities sees everyone who reported it.",
        "All of you get a notice when it's clean.",
      ],
      lines: [
        { text: "The comfort room floor is wet, but Ben has reported it already.", do: [{ show: "list", look: "Comfort rooms" }, { ring: "Comfort rooms", on: "Ben", up: 2, pad: 4 }] },
        { text: "Add yours to the same report. Tap the area, then Add to the report.", do: [{ tap: "Comfort rooms", then: "area", how: "up", on: "Tap" }, { tap: "Add to the report", then: "form", on: "then", look: "Note (optional)" }] },
        { text: "Write what you saw, and send it.", do: [{ show: "typed", on: "Write", look: "css:textarea" }, { tap: "Send report", then: "sent", on: "send" }] },
        { text: "Now both names are on it, so Facilities knows it bothers more people.", do: [{ ring: "css:.both-names", on: "names", pad: 5 }] },
        { text: "When it's clean, you both get a notice.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "ana")
        await scrollTo(page.getByText("Comfort rooms").first(), 0.45)
        await shot(page, "list")
        await openArea(page, "Comfort rooms")
        await shot(page, "area")
        await inWindow(page).getByText("Add to the report").click()
        await page.waitForTimeout(600)
        await shot(page, "form")
        await inWindow(page).locator("textarea").fill("There is no soap either.")
        await shot(page, "typed")
        await inWindow(page).getByText("Send report").click()
        await page.waitForTimeout(2500)
        await during(page, 10, 5)
        await inWindow(page).locator('section[aria-label="Open report"]').evaluate((el) => el.classList.add("both-names"))
        await shot(page, "sent")
      },
    },
    "help-take-back-report": {
      number: "10.10",
      title: "I reported the wrong area. What now?",
      level: "tricky",
      action,
      steps: [
        "Press the area, then Take back my report.",
        "If you were the only one, the report closes and the area goes back to how it was.",
        "If others reported it too, only yours goes away.",
        "You can report it again any time.",
      ],
      lines: [
        { text: "You reported an area, but it was already clean, or it was the wrong one.", do: [{ show: "area" }, { person: "Ben, in the warehouse", on: "reported" }] },
        { text: "Open it, and tap Take back my report.", do: [{ tap: "Take back my report", then: "taken", on: "Take" }] },
        { text: "Your report is gone, and the area goes back to how it was.", do: [{ ring: "Not yet", on: "back", pad: 6 }] },
        { text: "Did someone else report it too? Then theirs stays.", do: [] },
        { text: "The history keeps both: that you reported it, and that you took it back.", pause: 1, do: [{ look: "History", on: "history" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "ben")
        await scrollTo(page.getByText("Comfort rooms").first(), 0.45)
        await openArea(page, "Comfort rooms")
        await shot(page, "area")
        await inWindow(page).getByText("Take back my report").click()
        await page.waitForTimeout(2500)
        await during(page, 9, 40)
        await shot(page, "taken")
      },
    },
    "help-skip-area": {
      number: "10.11",
      title: "Facilities staff: the room is in use. What do I do?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "Press the area, then Skip today. Type a reason if you can, like Client meeting.",
        "Everyone sees that it was skipped, and why.",
        "It counts as handled, so your day can still be finished.",
        "Is the room free later? Press Mark clean. To take the skip back, press Undo skip.",
      ],
      lines: [
        { text: "The conference room has a meeting all day, so you can't clean it.", do: [{ show: "area" }, { person: "Gina, facilities", on: "clean" }] },
        { text: "Open it, and tap Skip today.", do: [{ tap: "Skip today", then: "form", on: "Skip", look: "Reason (optional)" }] },
        { text: "Type the reason, and tap Skip.", do: [{ show: "typed", on: "reason", look: "Reason (optional)" }, { tap: "Skip", then: "skipped", on: "tap" }] },
        { text: "Now everyone can see why it isn't clean, and your day can still be finished.", do: [{ ring: "Skipped by*", on: "why", pad: 8 }] },
        { text: "Is it free later? Clean it, and tap Mark clean.", pause: 1, do: [{ ring: "Mark clean", on: "Mark", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "gina")
        await openArea(page, "Conference Room")
        await shot(page, "area")
        await inWindow(page).getByText("Skip today").click()
        await page.waitForTimeout(500)
        await shot(page, "form")
        await inWindow(page).locator("input").last().fill("Client meeting until 5")
        await shot(page, "typed")
        await inWindow(page).getByText("Skip", { exact: true }).last().click()
        await page.waitForTimeout(1800)
        await during(page, 10, 5)
        await shot(page, "skipped")
      },
    },
    "help-undo-clean": {
      number: "10.12",
      title: "Facilities staff: I ticked the wrong area. How do I undo it?",
      level: "tricky",
      action,
      steps: [
        "Press the green check again. The area goes back to Not yet.",
        "Or open the area and press Undo clean.",
        "This works only today. After midnight, the day is closed.",
        "Your cleaning task corrects itself, until your head grades it.",
      ],
      lines: [
        { text: "You ticked Reception, but you cleaned another room.", do: [{ show: "list", look: "Reception" }, { person: "Gina, facilities", on: "cleaned" }] },
        { text: "Tap the same green check again.", do: [{ tap: "css:button.undo-room", then: "undone", on: "green", look: "Reception" }] },
        { text: "It says Not yet again.", do: [{ ring: "Reception", on: "Not", up: 2, pad: 4 }] },
        { text: "Now tick the right one. Your task for the day corrects itself.", do: [{ tap: "css:button.right-room", then: "right", on: "tick", look: "Conference Room" }] },
        { text: "You can only do this today. After midnight, the day is closed.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await facilities(open, "gina")
        const undo = page.getByRole("button", { name: "Undo clean for Reception" })
        await scrollTo(page.getByText("Reception").first(), 0.5)
        await undo.evaluate((el) => el.classList.add("undo-room"))
        await shot(page, "list")
        await undo.click()
        await page.waitForTimeout(2500)
        const right = page.getByRole("button", { name: "Mark Conference Room clean" })
        await right.evaluate((el) => el.classList.add("right-room"))
        await shot(page, "undone")
        await right.click()
        await page.waitForTimeout(1800)
        await during(page, 10, 5)
        await shot(page, "right")
      },
    },
  },
}
