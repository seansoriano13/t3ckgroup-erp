import { button, inWindow, picture, scrollTo } from "../screen.mjs"
import { at, db, people, seed } from "../seed.mjs"

const TODAY = at(0).slice(0, 10)
const WEEKDAY = new Date(Date.now() + 8 * 36e5).getUTCDay() || 7

/** A made-up morning: some areas are clean, one has a report, one was skipped, one isn't due today. */
export const morning = () =>
  db(async (client) => {
    const id = await people(client)
    const areas = Object.fromEntries((await client.query("select id, name from public.facility_areas")).rows.map((r) => [r.name, r.id]))
    await client.query("set session_replication_role = replica")
    await client.query("update public.facility_areas set weekdays = null")
    await client.query("update public.facility_areas set weekdays = $1 where name = 'Studio'", [[(WEEKDAY % 7) + 1]])
    for (const [name, minute] of [["Sales office", 5], ["Reception", 20], ["Admin office", 45]])
      await client.query("insert into public.facility_area_days (area_id, work_date, status, done_by, done_at) values ($1, $2, 'clean', $3, $4)", [areas[name], TODAY, id.gina, at(0, 8, minute)])
    await client.query("insert into public.facility_area_days (area_id, work_date, status, done_by, done_at, skip_reason) values ($1, $2, 'skipped', $3, $4, 'Locked for the stock count')", [areas["Stock room"], TODAY, id.gina, at(0, 9, 10)])
    const report = (await client.query("insert into public.facility_reports (area_id, created_at) values ($1, $2) returning id", [areas["Comfort rooms"], at(0, 9, 30)])).rows[0].id
    await client.query("insert into public.facility_report_people (report_id, employee_id, note, created_at) values ($1, $2, 'The floor is wet.', $3)", [report, id.ben, at(0, 9, 30)])
    await client.query("set session_replication_role = default")
  })

export default {
  async seed() {
    await seed()
    await morning()
  },
  tutorials: {
    "help-clean-today": {
      number: "10.1",
      title: "Which areas are clean today?",
      level: "basic",
      action: { label: "Open Facilities", to: "/facilities" },
      steps: [
        "Open Facilities in the side menu. It opens on today.",
        "The numbers at the top count the areas by status.",
        "Each area shows its status, floor by floor.",
        "Press Map to see the same areas on the floor plan, if yours has one.",
        "Use the arrows to look at an earlier day.",
      ],
      lines: [
        { text: "Is the conference room clean yet? You can check before you go down.", pause: 0.5, do: [{ show: "list" }] },
        { text: "Open Facilities. The numbers at the top count today's areas.", do: [{ ring: ["3 Clean", "1 Skipped", "1 Not due today"], on: "numbers", pad: 8 }] },
        { text: "Below, each area has its own status, floor by floor.", do: [{ look: "Reception", on: "Below" }, { ring: "Reception", on: "status", up: 2, pad: 4 }] },
        { text: "A clean one says who cleaned it, and when.", do: [{ ring: "first:Gina Demo*", on: "who", pad: 6 }] },
        { text: "The arrows take you to an earlier day.", pause: 1, do: [{ show: "yesterday", how: "down", on: "arrows" }, { ring: "css:main button:has(.lucide-chevron-left)", on: "earlier", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/facilities", "Reception")
        await page.waitForTimeout(800)
        await shot(page, "list")
        await button(page, "Previous day").click()
        await page.waitForTimeout(1200)
        await shot(page, "yesterday")
      },
    },
    "help-area-status": {
      number: "10.2",
      title: "What does each status mean?",
      level: "basic",
      action: { label: "Open Facilities", to: "/facilities" },
      steps: [
        "Clean: it was cleaned today.",
        "Not yet: nobody has cleaned it today.",
        "Needs cleaning: someone reported it, and nobody has fixed it yet.",
        "Skipped: Facilities didn't clean it today. If they gave a reason, it's shown too.",
        "Not due today: it isn't cleaned on this day of the week. Press the line at the bottom to see which ones.",
      ],
      lines: [
        { text: "Facilities has five statuses. Here is what each one means.", pause: 0.5, do: [{ show: "list" }] },
        { text: "Clean means it's done for today. Not yet means nobody has cleaned it today.", do: [{ ring: "Reception", on: "Clean", up: 2, pad: 4 }, { ring: "Conference Room", on: "Not", up: 2, pad: 4 }] },
        { text: "Needs cleaning means someone reported it, and it isn't fixed yet.", do: [{ ring: "Comfort rooms", on: "Needs", up: 2, pad: 4 }] },
        { text: "Skipped means they didn't clean it today. If they gave a reason, it's there too.", do: [{ show: "lower", how: "side", on: "Skipped", look: "Stock room" }, { ring: "Stock room", on: "didn't", up: 2, pad: 4 }] },
        { text: "Not due today is a short list at the bottom. Those areas are cleaned on other days.", pause: 1, do: [{ ring: ["Not due today (*", "Studio"], on: "due", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/facilities", "Reception")
        await page.waitForTimeout(800)
        await shot(page, "list")
        await page.getByText("Not due today (").click()
        await scrollTo(page.getByText("Studio", { exact: true }), 0.6)
        await page.waitForTimeout(500)
        await shot(page, "lower")
      },
    },
    "help-report-area": {
      number: "10.3",
      title: "How do I report an area that needs cleaning?",
      level: "basic",
      cover: 3,
      action: { label: "Open Facilities", to: "/facilities" },
      steps: [
        "Open Facilities, and press the area.",
        "Press Needs cleaning.",
        "Add a photo and a note if they help. Both are optional.",
        "Press Send report. Facilities gets a notice right away.",
        "You get a notice when it's clean. Reported by mistake? Press Take back my report.",
      ],
      recap: ["Tap the area", "Tap Needs cleaning", "Add a photo or a note", "Send report"],
      lines: [
        { text: "Saw a spill? Tell Facilities from your phone.", pause: 0.5, do: [{ show: "list" }] },
        { text: "Open Facilities, and tap the area.", do: [{ tap: "Conference Room", then: "area", how: "up", on: "tap" }] },
        { text: "Tap Needs cleaning.", do: [{ tap: "Needs cleaning", then: "form", on: "Tap" }] },
        { text: "Add a photo, or a short note. You can skip both.", do: [{ show: "filled", on: "photo" }, { ring: "css:[role=dialog] textarea", on: "note", up: 1, pad: 6 }] },
        { text: "Tap Send report. Facilities gets a notice right away.", do: [{ tap: "Send report", then: "sent", on: "Tap" }] },
        { text: "When it's clean, you get a notice too.", do: [{ ring: "Needs cleaning*", on: "clean", pad: 6 }] },
        { text: "Again: tap the area, Needs cleaning, add a photo or a note, and send.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/facilities", "Conference Room")
        await page.waitForTimeout(800)
        await shot(page, "list")
        await page.getByText("Conference Room").first().click()
        await button(inWindow(page), "Needs cleaning").waitFor()
        await page.waitForTimeout(700)
        await shot(page, "area")
        await button(inWindow(page), "Needs cleaning").click()
        await page.waitForTimeout(500)
        await shot(page, "form")
        await inWindow(page).locator("input[type=file]").first().setInputFiles(await picture(page, "spill"))
        await inWindow(page).locator("textarea").fill("Coffee spilled near the door.")
        await page.waitForTimeout(900)
        await shot(page, "filled")
        await button(inWindow(page), "Send report").click()
        await page.waitForTimeout(7000)
        await shot(page, "sent")
      },
    },
  },
}
