import { inWindow, scrollTo } from "../screen.mjs"
import { activities, at, db, groupTasks, leave, noRequests, people, put, remove, rpc, seed, workday } from "../seed.mjs"

const action = { label: "Open the Calendar", to: "/calendar" }
const day = (days) => at(days).slice(0, 10)
const DEMO = "Product demo for Sample Harbor"
const TEAM = "Weekly team meeting"
const SOON = workday(1)
/** The label of a form's field, with or without the star of a required one. */
const field = (page, label) => inWindow(page).getByText(new RegExp(`^${label.replace(/[()]/g, "\\$&")}\\s*\\*?$`)).last()
/** Presses a day of the month on show. */
const pressDay = (page, days) => page.getByTestId(`day-${day(days)}`).click()
/** Picks from the dropdown under a label of the form. */
const choose = async (page, label, option) => {
  await field(page, label).locator("xpath=following::*[@role='combobox'][1]").click()
  await page.waitForTimeout(300)
  await page.getByRole("option", { name: option, exact: true }).click()
  await page.waitForTimeout(400)
}
const near = (page, label, share = 0.35) => scrollTo(field(page, label), share)
const newForm = async (open, who) => {
  const page = await open(who, "/calendar", "My Activities")
  await page.waitForTimeout(1000)
  await page.getByRole("button", { name: /^New (Meeting|Activity)$/ }).last().click()
  await field(page, "Purpose").waitFor()
  // A week later than the sample Calendar, so nothing is booked yet
  await page.locator("[role=dialog] input[type=date]").first().fill(day(SOON + 7))
  await page.waitForTimeout(900)
  return page
}
/** Adds people under Participants. */
const invite = async (page, ...names) => {
  await near(page, "Participants", 0.4)
  for (const name of names) {
    await page.getByText("Add participants").click()
    await page.waitForTimeout(500)
    await page.getByText(name, { exact: true }).last().click()
    await page.waitForTimeout(500)
  }
  await near(page, "Participants", 0.4)
}
/** My Activities of one person, with one row on the screen. */
const mine = async (open, who, words) => {
  const page = await open(who, "/calendar", "My Activities")
  await page.waitForTimeout(800)
  await page.getByRole("button", { name: /My Activities/ }).first().click()
  await page.getByText(words).last().waitFor()
  await page.waitForTimeout(800)
  await scrollTo(page.getByText(words).last(), 0.35)
  return page
}
/** An Activity's own panel. */
const panel = async (open, who, words, date = 1) => {
  const id = (await db((client) => client.query("select d.id from public.meeting_requests r join public.meeting_request_days d on d.request_id = r.id where r.purpose = $1 order by d.starts_at", [words]))).rows[date - 1].id
  const page = await open(who, `/calendar?entry=meeting:${id}`, words)
  await page.getByText("Requested by").waitFor()
  await page.waitForTimeout(1200)
  return page
}
/** Puts the sample Calendar back as it was. */
const again = async () => {
  await remove("meeting_requests")
  await remove("activity_series")
  await activities()
}
const room = async (name = "Conference Room") => (await db((client) => client.query("select id from public.calendar_venues where name = $1", [name]))).rows[0].id
/** Four weekly meetings of Ana, in the room, filed through the ERP's own server. */
const weekly = async (first = SOON) => {
  const [id, venue] = [await db(people), await room()]
  await rpc("ana", "file_activity_series", {
    p_dates: [0, 7, 14, 21].map((n) => ({ starts_at: at(first + n, 15), ends_at: at(first + n, 16), venue_id: null })),
    p_unit: "week", p_every: 1, p_weekdays: [new Date(`${day(first)}T12:00:00+08:00`).getUTCDay() || 7], p_ends_on: null, p_ends_after: 4,
    p_facilitator_id: id.ana, p_purpose: TEAM, p_venue_id: venue, p_guests: [], p_participant_ids: [id.ben], p_meeting_type: "ONSITE", p_meeting_link: null, p_guest_emails: [], p_activity_type: "MEETING",
  })
  await put("meeting_requests set status = 'APPROVED' where purpose = $1", [TEAM])
}

/** How many days back last Wednesday was, as a day for `at`. */
const LAST_WEDNESDAY = -((new Date(`${day(0)}T12:00:00Z`).getUTCDay() + 4) % 7 || 7)
/** Says a Status was set right after the Activity, and opens the panel again to show it. */
const setThen = async (open, who, words, days, hour) => {
  await put("meeting_requests set activity_status_at = $2 where purpose = $1", [words, at(days, hour, 10)])
  return panel(open, who, words)
}

export default {
  async seed() {
    await seed()
    await noRequests()
    await groupTasks()
    await activities()
  },
  tutorials: {
    "help-online-meeting": {
      number: "6.5",
      title: "How do I file an online or hybrid meeting?",
      level: "everyday",
      action,
      steps: [
        "In the new meeting form, choose the Meeting type: Online or Hybrid.",
        "Paste the Meeting link. Make it first in Google Meet or Zoom, because the ERP doesn't make one.",
        "Hybrid also needs a Venue, for the people who come to the office.",
        "Under Guests, type the name and email of someone from outside the company. The ERP doesn't email them, so send the link yourself.",
        "Coworkers find the link on the Calendar, and on the bar at the top of the page when it's time.",
      ],
      lines: [
        { text: "Is your meeting on Google Meet or Zoom? Tell the form.", do: [{ show: "form" }] },
        { text: "Under Meeting type, choose Online, or Hybrid if some people come to the room.", do: [{ show: "types", on: "Meeting" }, { show: "hybrid", on: "Hybrid", look: "Meeting type*" }] },
        { text: "Paste the link here. The ERP doesn't make one for you.", do: [{ show: "link", on: "Paste" }, { ring: "Meeting link*", on: "here", up: 1, pad: 8 }] },
        { text: "Is someone from outside coming? Add their name under Guests.", do: [{ show: "guests", on: "outside", look: "Guests (outside the company)" }] },
        { text: "Send them the link yourself. The ERP only tells your coworkers.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await newForm(open, "ana")
        await shot(page, "form")
        await field(page, "Meeting type").locator("xpath=following::*[@role='combobox'][1]").click()
        await page.waitForTimeout(400)
        await shot(page, "types")
        await page.getByRole("option", { name: /hybrid/i }).click()
        await page.waitForTimeout(500)
        await shot(page, "hybrid")
        await page.getByPlaceholder(/Paste the link/).fill("https://meet.sample.demo/client-day")
        await scrollTo(page.getByPlaceholder(/Paste the link/), 0.45)
        await shot(page, "link")
        await page.getByPlaceholder("Name", { exact: true }).fill("Mr. Sample Client")
        await page.getByPlaceholder("Name", { exact: true }).press("Enter")
        await page.waitForTimeout(500)
        await near(page, "Guests (outside the company)")
        await shot(page, "guests")
      },
    },
    "help-repeat-meeting": {
      number: "6.6",
      title: "How do I repeat a meeting every week?",
      level: "everyday",
      action,
      steps: [
        "In the form, go down to Repeat and choose Every day, Every week or Every month. Custom lets you say every 2 weeks, for example.",
        "For Every week, tick the days.",
        "Under Ends, type how many times, or choose a last date. It stops at one year ahead.",
        "The form lists every date it will make. Check them, then press Send request.",
        "HR approves the whole series at once.",
      ],
      lines: [
        { text: "You have the same meeting every week. File it once.", do: [{ show: "form" }] },
        { text: "Go down to Repeat, and choose Every week.", do: [{ show: "repeat", on: "Repeat" }, { show: "weekly", on: "Every" }] },
        { text: "Say when it ends: after a number of times, or on a date.", do: [{ ring: "Ends*", on: "ends", up: 1, pad: 8 }] },
        { text: "The form shows every date it will make. Check them.", do: [{ show: "dates", on: "shows" }] },
        { text: "Send it. HR answers for all of them at once.", pause: 1, do: [{ tap: "Send request", on: "Send" }] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await newForm(open, "ana")
        await page.getByPlaceholder("What is the Activity for?").fill(TEAM)
        await page.locator("[role=dialog] input[type=date]").first().fill(day(SOON + 7))
        await choose(page, "Venue", "Conference Room")
        await shot(page, "form")
        await near(page, "Repeat", 0.4)
        await shot(page, "repeat")
        await choose(page, "Repeat", "Every week")
        await page.getByLabel("Number of times").fill("4")
        await page.waitForTimeout(1200)
        await near(page, "Repeat", 0.2)
        await shot(page, "weekly")
        await scrollTo(inWindow(page).locator("[data-testid=series-dates]"), 0.5)
        await shot(page, "dates")
      },
    },
    "help-activity-template": {
      number: "6.7",
      title: "How do I save a meeting as a template?",
      level: "everyday",
      action,
      steps: [
        "Fill in the form, then press Save as template and give it a name. You can also save one from an Activity that's already filed.",
        "It keeps the type, purpose, Venue, link, Participants and length.",
        "Next time, press Use a template at the top of the form and pick it. The button shows once you have a template.",
        "Set the date and the start time, then send.",
        "Only you see your templates. HR can also make one for everyone.",
      ],
      lines: [
        { text: "Do you file the same kind of meeting often? Save it as a template.", do: [{ show: "form" }] },
        { text: "Fill in the form once. Then tap Save as template, and give it a name.", do: [{ show: "save", on: "Then" }, { tap: "Save as template", then: "name", on: "tap", look: "Template name*" }] },
        { text: "Next time, tap Use a template, at the top of the form.", do: [{ show: "fresh", how: "side", on: "Next" }, { tap: "Use a template", then: "list", on: "Use", look: "My templates" }] },
        { text: "Pick it. The room, the people, and the purpose are filled in.", do: [{ tap: "Client meeting", then: "filled", on: "Pick" }, { look: "Venue*", on: "room" }, { show: "kept", on: "people", look: "Participants" }] },
        { text: "You only set the date and the time.", pause: 1, do: [{ show: "filled", on: "only", look: "Date*" }] },
      ],
      async record({ open, shot }) {
        await again()
        await remove("activity_templates")
        const page = await newForm(open, "ana")
        await choose(page, "Venue", "Conference Room")
        await page.getByPlaceholder("What is the Activity for?").fill("Client meeting")
        await invite(page, "Hugo Demo")
        await near(page, "Activity type", 0.04)
        await shot(page, "form")
        await scrollTo(page.getByText("Save as template").last(), 0.6)
        await shot(page, "save")
        await page.getByText("Save as template").last().click()
        await page.getByPlaceholder("e.g. Weekly sales meeting").fill("Client meeting")
        await page.waitForTimeout(500)
        await shot(page, "name")
        await inWindow(page).getByRole("button", { name: /^Save/ }).last().click()
        await page.waitForTimeout(2000)
        const fresh = await newForm(open, "ana")
        await shot(fresh, "fresh")
        await fresh.getByText("Use a template").first().click()
        await fresh.getByText("Client meeting", { exact: true }).last().waitFor()
        await fresh.waitForTimeout(500)
        await shot(fresh, "list")
        await fresh.getByText("Client meeting", { exact: true }).last().click()
        await fresh.waitForTimeout(1000)
        await shot(fresh, "filled")
        await near(fresh, "Participants", 0.3)
        await shot(fresh, "kept")
      },
    },
    "help-activity-status": {
      number: "6.8",
      title: "How do I say how it went?",
      level: "everyday",
      action,
      steps: [
        "Open the Activity on the Calendar, or in My Activities, and press + Status.",
        "Type a word, like Done or Delivered, or press one that was used before. Add a note if it helps, like a DR number.",
        "Press Save. The others in it get a notice, and the word shows on the Calendar.",
        "The person who filed it, its Lead, its Participants, HR and Super Admins can set it.",
        "Didn't happen? Cancel it instead.",
      ],
      lines: [
        { text: "The delivery is finished. Tell everyone how it went.", do: [{ show: "panel" }, { person: "Ben, one of the crew", on: "delivery" }] },
        { text: "Open it on the Calendar, and tap Status.", do: [{ tap: "Status", then: "box", on: "tap" }] },
        { text: "Tap a word that people used before, or type your own.", do: [{ ring: "css:.words", on: "word", pad: 6 }] },
        { text: "The others get a notice, and the word shows on the Calendar.", do: [{ show: "set", on: "others" }, { ring: "Delivered*", on: "word", pad: 6 }] },
        { text: "Anyone in the Activity can do this. You don't have to wait for the one who filed it.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        const what = "Load the year-end deliveries"
        await put("meeting_request_days set starts_at = $2, ends_at = $3 where request_id = (select id from public.meeting_requests where purpose = $1)", [what, at(LAST_WEDNESDAY, 13), at(LAST_WEDNESDAY, 16)])
        await put("meeting_requests set starts_at = $2, ends_at = $3 where purpose = $1", [what, at(LAST_WEDNESDAY, 13), at(LAST_WEDNESDAY, 16)])
        const page = await panel(open, "ben", what)
        await shot(page, "panel")
        await page.getByRole("button", { name: /Set the Status/ }).last().click()
        await page.waitForTimeout(900)
        await page.locator("[aria-label='Used before']").evaluate((el) => el.classList.add("words"))
        await shot(page, "box")
        await page.getByRole("button", { name: "Delivered", exact: true }).click()
        await page.waitForTimeout(2500)
        await shot(await setThen(open, "ben", what, LAST_WEDNESDAY, 16), "set")
      },
    },
    "help-change-meeting": {
      number: "6.9",
      title: "How do I change or cancel my meeting?",
      level: "everyday",
      action,
      steps: [
        "On the Calendar, press My Activities and find it. Or press it on its day.",
        "Press Edit, change what you need, and press Save changes. If it was approved, the others in it get a notice.",
        "A meeting in a room goes back to HR after you change it. The room stays held for you.",
        "Press Cancel to call it off. The room is free at once. This can't be undone.",
        "Only the person who filed it can change it. HR can cancel it before it starts, with a reason.",
      ],
      lines: [
        { text: "Your meeting has to move. Open My Activities on the Calendar.", do: [{ show: "list" }] },
        { text: "Find it, and tap Edit.", do: [{ tap: "css:button.edit-demo", then: "form", how: "up", on: "Edit" }] },
        { text: "Change the time, and tap Save changes. If it uses a room, HR approves it again.", do: [{ show: "time", on: "time", look: "Start*" }, { tap: "Save changes", on: "Save" }] },
        { text: "Is it off? Tap Cancel instead, and the room is free at once.", do: [{ show: "list", how: "down", on: "off" }, { tap: "css:button.cancel-demo", then: "sure", on: "Cancel", look: "Cancel this Activity?" }] },
        { text: "Only the one who filed it can change it.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await mine(open, "ana", DEMO)
        const row = page.locator("[data-testid=my-activity-row]", { hasText: DEMO })
        const [edit, cancel] = [row.getByRole("button", { name: "Edit" }), row.getByRole("button", { name: "Cancel" })]
        await edit.evaluate((el) => el.classList.add("edit-demo"))
        await cancel.evaluate((el) => el.classList.add("cancel-demo"))
        await shot(page, "list")
        await cancel.click()
        await page.waitForTimeout(700)
        await shot(page, "sure")
        await page.getByText("Keep it").click()
        await page.waitForTimeout(500)
        await edit.click()
        await field(page, "Purpose").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "form")
        await choose(page, "End", "15:00")
        await choose(page, "Start", "14:00")
        await near(page, "Start", 0.45)
        await shot(page, "time")
      },
    },
    "help-who-is-out": {
      number: "6.10",
      title: "Who's out today, and what's due?",
      level: "everyday",
      action,
      steps: [
        "Press a day on the Calendar. Its list shows who has an approved leave, Offset or undertime.",
        "Holidays are there too.",
        "The due dates of your Group Tasks show on their day. Press one, then Open Group Task.",
        "Don't see them? Press Filters and turn on Time Off or Due Dates under Layers.",
      ],
      lines: [
        { text: "Before you plan something, see who's out.", do: [{ show: "month" }] },
        { text: "Tap a day. Under the month, you see who's on leave.", do: [{ show: "day", on: "Tap" }, { ring: "css:.on-leave", on: "leave", pad: 6 }] },
        { text: "The due dates of your Group Tasks are on the Calendar too.", do: [{ show: "due", on: "due" }, { ring: "css:.due-task", on: "Calendar", pad: 6 }] },
        { text: "Tap one, and you can go to the task.", do: [{ tap: "css:.due-task", then: "task", how: "up", on: "Tap", look: "Due Date" }, { ring: "Open Group Task", on: "go", pad: 6 }] },
        { text: "Something missing? Tap Filters, and check what's turned on.", pause: 1, do: [{ show: "layers", how: "up", on: "Filters" }] },
      ],
      async record({ open, shot }) {
        await again()
        await noRequests()
        await leave("ella", { day: workday(2), head: "ivy" })
        await put("sil_leaves set status = 'APPROVED', head_status = 'APPROVED'")
        const page = await open("ana", "/calendar", "My Activities")
        await page.waitForTimeout(1500)
        await shot(page, "month")
        await pressDay(page, workday(2))
        const out = page.locator("main").getByText(/^Ella D\./).last()
        await out.waitFor()
        await out.evaluate((el) => (el.closest("button, li") ?? el).classList.add("on-leave"))
        await scrollTo(out, 0.6)
        await shot(page, "day")
        await pressDay(page, 3)
        const due = page.locator("main").getByText(/Prepare the client day/).last()
        await due.waitFor()
        await due.evaluate((el) => (el.closest("button, li") ?? el).classList.add("due-task"))
        await scrollTo(due, 0.6)
        await shot(page, "due")
        await due.click()
        await page.getByText("Open Group Task").waitFor()
        await page.waitForTimeout(800)
        await shot(page, "task")
        await page.goBack()
        await page.waitForTimeout(800)
        await page.getByRole("button", { name: /Filters/ }).last().click()
        await page.getByText("Layers").waitFor()
        await page.waitForTimeout(500)
        await shot(page, "layers")
        await noRequests()
      },
    },
    "help-activity-bar": {
      number: "6.11",
      title: "What's the bar at the top of the page?",
      level: "everyday",
      action,
      steps: [
        "It shows your own approved Activity: from 15 minutes before it starts, until it ends.",
        "After one ends, it tells you when the next one is today.",
        "Press Join to open the meeting link, or View to see it on the Calendar.",
        "Press the X to hide it. It comes back for your next Activity.",
      ],
      lines: [
        { text: "Sometimes a bar shows at the top of the ERP. It's about your next meeting.", do: [{ show: "soon" }, { ring: "css:[role=region]", on: "bar", pad: 4 }] },
        { text: "It comes fifteen minutes before the start, on any page you're on.", do: [] },
        { text: "Is it online? Tap Join, and the meeting opens.", do: [{ ring: "Join", on: "Join", pad: 5 }] },
        { text: "Tap View to see the room, and who's in it.", do: [{ ring: "View", on: "View", pad: 5 }] },
        { text: "While it's on, the bar is green. Tap the X if you don't need it.", pause: 1, do: [{ show: "now", on: "green" }, { ring: "css:[role=region] button:has(.lucide-x)", on: "X", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        // The ERP keeps Activities on the quarter hour, so this one starts at the next quarter, then at the last one (not in the last hour before midnight in Manila)
        const quarter = Math.ceil((Date.now() + 6e4) / 9e5) * 9e5
        const set = async (from) => {
          const times = [new Date(from).toISOString(), new Date(from + 18e5).toISOString()]
          const id = (await db((client) => client.query("select id from public.meeting_requests where purpose = $1", [DEMO]))).rows[0].id
          await put("meeting_requests set starts_at = $2, ends_at = $3, meeting_type = 'HYBRID', meeting_link = 'https://meet.sample.demo/harbor' where id = $1", [id, ...times])
          await put("meeting_request_days set starts_at = $2, ends_at = $3 where request_id = $1", [id, ...times])
        }
        for (const [name, from] of [["soon", quarter], ["now", quarter - 9e5]]) {
          await set(from)
          const page = await open("ana", "/tasks", DEMO)
          await page.waitForTimeout(1200)
          await shot(page, name)
        }
        await again()
      },
    },
    "help-head-activities": {
      number: "6.12",
      title: "For heads: how do I plan work on the Calendar?",
      level: "everyday",
      action,
      steps: [
        "On the Calendar, press New Activity and choose the Activity type.",
        "Admin Task is for office work, Operations Task is for a delivery or work at a site, and Event is for things like a company outing.",
        "These can run over several days: set From and To, and change the hours of one day if it's different.",
        "They're approved right away. There's no Venue to book.",
        "The Lead and the Participants get a notice.",
      ],
      lines: [
        { text: "Heads can put more than meetings on the Calendar.", do: [{ show: "form" }, { person: "Cara, department head", on: "Heads" }] },
        { text: "Under Activity type, choose an Admin Task, an Operations Task, or an Event.", do: [{ show: "types", on: "choose" }] },
        { text: "A delivery is an Operations Task. It can run for several days.", do: [{ show: "days", on: "delivery" }, { look: "To*", on: "several" }] },
        { text: "Add the people who go with it. They get a notice.", do: [{ show: "people", on: "people", look: "Participants" }] },
        { text: "It doesn't wait for HR. It's on the Calendar as soon as you send it.", pause: 1, do: [{ ring: "Send request", on: "send", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await newForm(open, "cara")
        await shot(page, "form")
        await field(page, "Activity type").locator("xpath=following::*[@role='combobox'][1]").click()
        await page.waitForTimeout(400)
        await shot(page, "types")
        await page.getByRole("option", { name: "Operations Task" }).click()
        await page.waitForTimeout(500)
        const dates = page.locator("[role=dialog] input[type=date]")
        await dates.nth(0).fill(day(SOON + 7))
        await dates.nth(1).fill(day(SOON + 9))
        await page.waitForTimeout(600)
        await page.getByPlaceholder("What is the Activity for?").fill("Deliver the harnesses to Sample Harbor")
        await choose(page, "End", "17:00")
        await near(page, "From", 0.05)
        await shot(page, "days")
        await invite(page, "Ben Demo")
        await shot(page, "people")
      },
    },
    "help-room-taken": {
      number: "6.13",
      title: "The room is taken. What do I do?",
      level: "tricky",
      action,
      steps: [
        "The form says who has the room, and from when to when. You can't send it for that time.",
        "Under the room, see what's booked on that day, and pick a free time.",
        "Or pick another Venue, or make it an Online meeting.",
        "A request that waits for HR holds the room too.",
        "Need that time? Ask the person who booked it.",
      ],
      lines: [
        { text: "You pick a room and a time, but you can't send it.", do: [{ show: "clash" }] },
        { text: "The form tells you why: someone has the room already.", do: [{ ring: "Conference Room is already held*", on: "someone", pad: 6 }] },
        { text: "Here you see everything booked in that room on that day.", do: [{ show: "booked", on: "everything" }, { ring: "css:.booked", on: "room", pad: 6 }] },
        { text: "Pick a time that's free, and the message goes away.", do: [{ show: "free", on: "free", look: "Start*" }] },
        { text: "Or choose another room, or make it an online meeting.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await newForm(open, "ben")
        await page.getByPlaceholder("What is the Activity for?").fill("Plan the January deliveries")
        await choose(page, "Venue", "Conference Room")
        await page.locator("[role=dialog] input[type=date]").first().fill(day(2))
        await choose(page, "End", "11:00")
        await choose(page, "Start", "10:00")
        await page.waitForTimeout(1500)
        await near(page, "Start", 0.35)
        await page.locator("[data-testid=venue-preview]").evaluate((el) => el.classList.add("booked"))
        await shot(page, "clash")
        await scrollTo(page.locator("[data-testid=venue-preview]"), 0.45)
        await shot(page, "booked")
        await choose(page, "End", "15:00")
        await choose(page, "Start", "14:00")
        await page.waitForTimeout(800)
        await near(page, "Start", 0.35)
        await shot(page, "free")
      },
    },
    "help-repeat-booked": {
      number: "6.14",
      title: "One of my repeat dates is booked. Now what?",
      level: "tricky",
      action,
      steps: [
        "The form says in red how many dates are already booked, and marks them in the list.",
        "Press Skip this date to leave it out. Changed your mind? Press Add back.",
        "Or pick Another Venue for that date only.",
        "Do this for every booked date, then press Send request.",
      ],
      lines: [
        { text: "You repeat a meeting every week, and one date is already booked.", do: [{ show: "booked" }, { ring: "css:.booked-row", on: "one", pad: 6 }] },
        { text: "You can't send it like this. You have two choices.", do: [{ ring: ["Skip this date", "css:.booked-row [role=combobox]"], on: "choices", pad: 6 }] },
        { text: "Tap Skip this date, and that week has no meeting.", do: [{ tap: "Skip this date", then: "skipped", on: "Skip", look: "Skipped" }] },
        { text: "Or pick another room, only for that date.", do: [{ show: "booked", on: "another" }, { ring: "Another Venue", on: "room", up: 1, pad: 5 }] },
        { text: "The other weeks stay the same. Now you can send it.", pause: 1, do: [{ show: "skipped", on: "other", look: "Skipped" }] },
      ],
      async record({ open, shot }) {
        await again()
        const id = await db(people)
        await rpc("dan", "file_activity_series", {
          p_dates: [0, 1].map((n) => ({ starts_at: at(SOON + 14 + n, 9), ends_at: at(SOON + 14 + n, 10), venue_id: null })),
          p_unit: "day", p_every: 1, p_weekdays: [], p_ends_on: null, p_ends_after: 2, p_facilitator_id: id.dan, p_purpose: "Supplier visit", p_venue_id: await room(),
          p_guests: [], p_participant_ids: [], p_meeting_type: "ONSITE", p_meeting_link: null, p_guest_emails: [], p_activity_type: "MEETING",
        })
        const page = await newForm(open, "ana")
        await page.getByPlaceholder("What is the Activity for?").fill(TEAM)
        await choose(page, "Venue", "Conference Room")
        await page.locator("[role=dialog] input[type=date]").first().fill(day(SOON + 7))
        await choose(page, "Start", "09:00")
        await choose(page, "End", "10:00")
        await choose(page, "Repeat", "Every week")
        await page.getByLabel("Number of times").fill("4")
        await page.getByText("Skip this date").first().waitFor()
        await page.waitForTimeout(800)
        await page.getByText("Skip this date").first().evaluate((el) => el.closest("li").classList.add("booked-row"))
        await scrollTo(page.getByText("Skip this date").first(), 0.5)
        await shot(page, "booked")
        await page.getByText("Skip this date").first().click()
        await page.waitForTimeout(800)
        await shot(page, "skipped")
      },
    },
    "help-change-one-date": {
      number: "6.15",
      title: "Can I change only one date of a repeating meeting?",
      level: "tricky",
      action,
      steps: [
        "Open that date on the Calendar and press Edit.",
        "Choose This meeting only, or This and the following.",
        "This meeting only changes that one date. It stays in the series, marked as changed.",
        "This and the following also changes the later dates. You can change how it repeats too.",
        "Cancel asks the same question.",
      ],
      lines: [
        { text: "You have a meeting every week, but one week it needs another time.", do: [{ show: "panel" }] },
        { text: "Open that date, and tap Edit. The ERP asks which dates you mean.", do: [{ tap: "Edit", then: "which", how: "up", on: "Edit", look: "Change which dates?" }] },
        { text: "This meeting only changes one date. The others stay.", do: [{ ring: "This meeting only", on: "only", up: 1, pad: 5 }] },
        { text: "This and the following changes that date, and every one after it.", do: [{ show: "following", on: "following" }, { ring: "This and the following", on: "following", up: 1, pad: 5 }] },
        { text: "It's the same when you cancel. Dates before it never change.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await weekly()
        const page = await panel(open, "ana", TEAM, 2)
        await shot(page, "panel")
        await page.getByRole("button", { name: "Edit" }).last().click()
        await page.getByText("This and the following").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "which")
        await page.getByText("This and the following").click()
        await page.waitForTimeout(400)
        await shot(page, "following")
      },
    },
    "help-which-wait-hr": {
      number: "6.16",
      title: "Does HR have to approve my meeting?",
      level: "tricky",
      action,
      steps: [
        "A meeting that books a room waits for HR. Until then it's pending, but the room is held for you.",
        "An online meeting doesn't wait. It's approved right away.",
        "Admin Tasks, Operations Tasks and Events are approved right away too.",
        "See where it is in My Activities: Waiting for HR, Approved or Returned.",
        "HR can change these rules in Settings.",
      ],
      lines: [
        { text: "Some meetings wait for HR, and some don't. Here's how you know.", do: [{ show: "list" }] },
        { text: "Does it use a room? Then HR has to approve it.", do: [{ ring: "Waiting for HR", on: "approve", pad: 5 }] },
        { text: "Don't worry about the room. It's already held for you while you wait.", do: [] },
        { text: "Is it only online? Then it's approved right away.", do: [{ show: "online", on: "online" }, { ring: "css:.online-row", on: "approved", pad: 4 }] },
        { text: "You see both in My Activities, on the Calendar.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await copyOf("Plan the client day", { days: SOON + 7, status: "PENDING_HR" })
        await copyOf("Call with the supplier", { days: SOON + 8, status: "APPROVED", online: true })
        const page = await mine(open, "ana", "Plan the client day")
        await shot(page, "list")
        const row = page.locator("[data-testid=my-activity-row]", { hasText: "Call with the supplier" })
        await row.evaluate((el) => el.classList.add("online-row"))
        await scrollTo(row, 0.5)
        await shot(page, "online")
      },
    },
    "help-meeting-returned": {
      number: "6.17",
      title: "HR returned my meeting. What now?",
      level: "tricky",
      action,
      steps: [
        "Open My Activities on the Calendar. The meeting says Returned, with HR's reason.",
        "Press Send again. The form opens with what you filed.",
        "Fix what HR asked for, then press Send again.",
        "Do it before the meeting starts. After that, file a new one.",
      ],
      lines: [
        { text: "HR returned your meeting. Look in My Activities, on the Calendar.", do: [{ show: "list" }, { ring: "Returned", on: "returned", pad: 5 }] },
        { text: "HR's reason is right there.", do: [{ ring: "Returned:*", on: "reason", pad: 6 }] },
        { text: "Tap Send again. The form opens with everything you typed.", do: [{ tap: "Send again", then: "form", how: "up", on: "Send" }] },
        { text: "Fix what HR asked for. Then, at the bottom, tap Send again.", do: [{ show: "bottom", on: "Fix", look: "Venue*" }, { tap: "Send again", on: "tap" }] },
        { text: "Do this before the meeting starts.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await copyOf("Plan the client day", { days: SOON + 7, status: "PENDING_HR" })
        await put("meeting_requests set status = 'RETURNED', return_note = 'Please use the Admin Office. The Conference Room is being painted.', returned_by = (select id from public.employees where name = 'Finn Demo') where purpose = 'Plan the client day'")
        const page = await mine(open, "ana", "Plan the client day")
        await shot(page, "list")
        await page.getByRole("button", { name: "Send again" }).first().click()
        await field(page, "Purpose").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "form")
        await choose(page, "Venue", "Admin Office")
        await shot(page, "bottom")
      },
    },
    "help-correct-after": {
      number: "6.18",
      title: "The meeting took longer. Can I correct it after?",
      level: "tricky",
      action,
      steps: [
        "Yes. Open it on the Calendar or in My Activities, even after its day, and press Edit.",
        "Change the times, the Venue or the people to what really happened, then press Save changes.",
        "Only the person who filed it can do this.",
        "The ERP keeps a record of what it was before.",
      ],
      lines: [
        { text: "The meeting was planned for one hour, but it took two.", do: [{ show: "panel" }] },
        { text: "If you filed it, you can correct it, even after the day.", do: [{ tap: "Edit", then: "form", how: "up", on: "correct" }] },
        { text: "Change the end time to when it really ended.", do: [{ show: "times", on: "end", look: "End*" }] },
        { text: "Was someone else there too? Add them under Participants.", do: [{ show: "people", on: "Participants", look: "Participants" }] },
        { text: "Then tap Save changes. Now the Calendar shows what really happened.", pause: 1, do: [{ tap: "Save changes", on: "Save" }] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await panel(open, "ana", "Call with Sample Clinic")
        await shot(page, "panel")
        await page.getByRole("button", { name: "Edit" }).last().click()
        await field(page, "Purpose").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "form")
        await choose(page, "End", "17:00")
        await near(page, "End", 0.45)
        await shot(page, "times")
        await invite(page, "Hugo Demo")
        await shot(page, "people")
      },
    },
    "help-status-not-cancel": {
      number: "6.19",
      title: "It's finished. Should I cancel it?",
      level: "tricky",
      action,
      steps: [
        "No. Cancel means it didn't happen.",
        "Press + Status and choose Done, or another word that says how it went.",
        "It stays on the Calendar as a record.",
        "Words like Cancelled or Approved can't be a Status, because they belong to the approval.",
      ],
      lines: [
        { text: "Your meeting is over. How do you mark it as finished?", do: [{ show: "panel" }] },
        { text: "Don't cancel it. Cancel means it never happened.", do: [{ ring: "Cancel", on: "cancel", pad: 5 }] },
        { text: "Tap Status instead. It asks how it went, so choose Done.", do: [{ tap: "Status", then: "box", on: "Tap" }, { tap: "Done", then: "done", on: "Done" }] },
        { text: "Now everyone knows it's finished, and it stays on the record.", do: [{ ring: "Done*", on: "finished", pad: 6 }] },
        { text: "Did it really not happen? Then cancel it, and say why.", pause: 1, do: [{ ring: "Cancel", on: "cancel", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await panel(open, "ana", "Call with Sample Clinic")
        await shot(page, "panel")
        await page.getByRole("button", { name: /Set the Status/ }).last().click()
        await page.waitForTimeout(900)
        await shot(page, "box")
        await page.getByRole("button", { name: "Done", exact: true }).click()
        await page.waitForTimeout(2500)
        await shot(await setThen(open, "ana", "Call with Sample Clinic", -5, 16), "done")
      },
    },
    "help-activity-types": {
      number: "6.20",
      title: "Why can I only file a Meeting?",
      level: "tricky",
      action,
      steps: [
        "Everyone can file a Meeting.",
        "Admin Task, Operations Task and Event are for department heads. HR can also allow one person for a type.",
        "Not a head? Ask your head to file it, and to make you the Lead.",
        "A Group Task goes on the Calendar from the Group Task itself.",
      ],
      lines: [
        { text: "You want to plan a delivery, but the form only offers a Meeting.", do: [{ person: "Ben, in the warehouse", show: "ben", on: "You" }, { ring: "Activity type*", on: "Meeting", up: 1, pad: 6 }] },
        { text: "Everyone can file a Meeting. The other types are for department heads.", do: [{ person: "Cara, department head", show: "cara", how: "side", on: "other" }] },
        { text: "So ask your head to file it. They can make you the Lead.", do: [{ show: "lead", on: "Lead", look: "Lead*" }] },
        { text: "Do you do this often? HR can allow you to file that type yourself.", pause: 1, do: [{ person: "Ben, in the warehouse", show: "ben", how: "side", on: "you" }] },
      ],
      async record({ open, shot }) {
        await again()
        for (const who of ["ben", "cara"]) {
          const page = await newForm(open, who)
          await field(page, "Activity type").locator("xpath=following::*[@role='combobox'][1]").click()
          await page.waitForTimeout(400)
          await shot(page, who)
          if (who === "cara") {
            await page.getByRole("option", { name: "Operations Task" }).click()
            await page.waitForTimeout(400)
            await choose(page, "Lead", "Ben Demo")
            await near(page, "Lead", 0.45)
            await shot(page, "lead")
          }
        }
      },
    },
    "help-sor-dates": {
      number: "6.21",
      title: "Why don't I see an SOR's delivery date?",
      level: "tricky",
      action,
      steps: [
        "The Calendar shows an SOR's dates, like its Date of Delivery, only to people who can open that SOR.",
        "Can you open the SOR? Then press Filters and check that SOR dates is on, under Layers.",
        "Still nothing? The date may be empty in the SOR.",
        "Not in the deal's team? Ask the person who owns the deal.",
      ],
      lines: [
        { text: "Hugo sees a delivery date on the Calendar.", do: [{ person: "Hugo, department head", show: "hugo", on: "Hugo" }, { ring: "css:.sor-date", on: "delivery", pad: 6 }] },
        { text: "Ben opens the same day, and it isn't there.", do: [{ person: "Ben, in the warehouse", show: "ben", how: "side", on: "Ben", look: "css:.day-list" }] },
        { text: "That's normal. An SOR's dates show only to people who can open that SOR.", do: [] },
        { text: "Can you open it? Then check Filters. SOR dates must be on.", do: [{ show: "layers", how: "up", on: "Filters", look: "Layers" }, { ring: "css:.sor-layer", on: "SOR", pad: 4 }] },
        { text: "Not on that deal? Ask the one who owns it for the date.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        const id = await db(people)
        await db(async (client) => {
          await client.query("set session_replication_role = replica")
          await client.query(
            "insert into public.sales_opportunities (registered_by, lead_source, client_name, project_title, sales_reference, serial_no, date_of_delivery) values ($1, 'REFERRAL', 'Sample Harbor', 'Sample Harbor walkway', 'S99001', 990001, $2)",
            [id.hugo, day(workday(3))],
          )
        })
        try {
          const page = await open("hugo", "/calendar", "My Activities")
          await page.waitForTimeout(1500)
          await pressDay(page, workday(3))
          const date = page.locator("main").getByText(/Date of Delivery/).last()
          await date.waitFor()
          await date.evaluate((el) => (el.closest("button, li") ?? el).classList.add("sor-date"))
          await scrollTo(date, 0.6)
          await shot(page, "hugo")
          const ben = await open("ben", "/calendar", "My Activities")
          await ben.waitForTimeout(1500)
          await pressDay(ben, workday(3))
          await ben.waitForTimeout(800)
          const list = ben.getByTestId("agenda-day")
          await list.evaluate((el) => el.classList.add("day-list"))
          await scrollTo(list, 0.5)
          await shot(ben, "ben")
          await ben.getByRole("button", { name: /Filters/ }).last().click()
          await ben.getByText("Layers").waitFor()
          await ben.waitForTimeout(500)
          await ben.getByRole("button", { name: /^SOR dates/ }).last().evaluate((el) => el.classList.add("sor-layer"))
          await shot(ben, "layers")
        } finally {
          await remove("sales_opportunities where serial_no = 990001")
        }
      },
    },
  },
}

/** One more Activity of Ana, a week or so ahead. */
async function copyOf(purpose, { days, status, online = false }) {
  const [id, venue] = [await db(people), await room()]
  await db(async (client) => {
    await client.query("set session_replication_role = replica")
    const made = (
      await client.query(
        "insert into public.meeting_requests (applicant_id, facilitator_id, venue_id, starts_at, ends_at, purpose, status, meeting_type, meeting_link, activity_type) values ($1, $1, $2, $3, $4, $5, $6, $7, $8, 'MEETING') returning id",
        [id.ana, online ? null : venue, at(days, 10), at(days, 11), purpose, status, online ? "ONLINE" : "ONSITE", online ? "https://meet.sample.demo/supplier" : null],
      )
    ).rows[0].id
    await client.query("insert into public.meeting_request_days (request_id, starts_at, ends_at) values ($1, $2, $3)", [made, at(days, 10), at(days, 11)])
  })
}
