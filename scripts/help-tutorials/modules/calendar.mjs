import { button, inWindow, scrollTo } from "../screen.mjs"
import { activities, at, groupTasks, seed } from "../seed.mjs"

const day = (days) => at(days).slice(0, 10)
/** Presses a day of the month on show. */
export const pressDay = (page, days) => page.locator("main").getByRole("button", { name: new RegExp(`\\b${Number(day(days).slice(8))}\\b`) }).last().click()
const pick = async (page, label, option) => {
  await inWindow(page).getByRole("combobox").nth(label).click()
  await page.waitForTimeout(300)
  await page.getByRole("option", { name: option, exact: true }).click()
  await page.waitForTimeout(300)
}

export default {
  async seed() {
    await seed()
    await groupTasks()
    await activities()
  },
  tutorials: {
    "help-read-calendar": {
      number: "6.1",
      title: "How do I read the Calendar?",
      level: "basic",
      action: { label: "Open the Calendar", to: "/calendar" },
      steps: [
        "Open Calendar in the side menu. It shows the whole company.",
        "Each colored dot is something on that day. The colors are explained under the month.",
        "Press a day to see its list. Press an item to open it.",
        "Use the arrows to change the month, and Today to come back.",
        "On a PC, press Gantt to see rooms and people side by side, across the weeks.",
      ],
      lines: [
        { text: "The Calendar shows what the whole company is doing.", pause: 0.5, do: [{ show: "month" }] },
        { text: "Each dot is something on that day. The colors are explained below the month.", do: [{ look: "Meeting", on: "dot" }, { ring: ["Meeting", "Undertime", "Pending"], on: "colors", pad: 8 }] },
        { text: "Tap a day, and its list opens under the month.", do: [{ show: "day", on: "Tap" }, { ring: "Product demo*", on: "list", up: 2, pad: 6 }] },
        { text: "Tap an item to see where it is, who's in it, and what it's for.", do: [{ tap: "Product demo*", then: "item", how: "up", on: "Tap" }] },
        { text: "The arrows change the month. Today brings you back.", do: [{ show: "day", how: "down", on: "arrows" }, { ring: "Today", on: "Today" }] },
        { text: "On a PC, you also get a Gantt. It puts rooms and people side by side, so you can see who's free.", pause: 1, do: [{ rows: [["Calendar", "A month, and each day's list"], ["Gantt, on a PC", "Rooms and people, side by side"]], says: ["also", "Gantt"], on: "PC" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/calendar", "My Activities")
        await shot(page, "month")
        await pressDay(page, 2)
        await page.getByText("Product demo for Sample Harbor").last().waitFor()
        await shot(page, "day")
        await page.getByText("Product demo for Sample Harbor").last().click()
        await page.waitForTimeout(1500)
        await shot(page, "item")
      },
    },
    "help-book-meeting": {
      number: "6.2",
      title: "How do I book a meeting and a room?",
      level: "basic",
      action: { label: "Open the Calendar", to: "/calendar" },
      steps: [
        "On the Calendar, press New Meeting.",
        "Pick the Venue, then the date, the start and the end.",
        "Press Add participants to invite coworkers. Add guests from outside by name.",
        "Type what it's for, and press Send request.",
        "The room is held for you right away. HR approves it, and everyone invited gets a notice.",
      ],
      recap: ["New Meeting", "Room, date and time", "Who's coming, and why", "Send request"],
      lines: [
        { text: "Need a room for a meeting? Book both at once.", pause: 0.5, do: [{ show: "month" }] },
        { text: "On the Calendar, tap New Meeting.", do: [{ tap: "New Meeting", then: "form", how: "up", on: "tap" }] },
        { text: "Pick the room under Venue. Then the date, and the time.", do: [{ show: "venue", on: "room", look: "Venue*" }, { show: "time", on: "date", look: "Start*" }] },
        { text: "The form shows what the room is already booked for that day.", do: [{ ring: ["Conference room on this day", "Nothing is held yet*"], on: "booked", pad: 8 }] },
        { text: "Add the people who are coming, and write what it's for.", do: [{ show: "people", on: "people", look: "Participants*" }, { show: "purpose", on: "write", look: "Purpose*" }] },
        { text: "Tap Send request. The room is held for you, while HR approves it.", do: [{ tap: "Send request", then: "sent", how: "down", on: "Send" }] },
        { text: "So: New Meeting, the room and time, the people, then send.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/calendar", "New Meeting")
        await shot(page, "month")
        await button(page, "New Meeting").click()
        await page.getByText(/^venue/i).last().waitFor()
        await page.waitForTimeout(700)
        await shot(page, "form")
        await pick(page, 2, "Conference Room")
        await shot(page, "venue")
        await inWindow(page).locator("input[type=date]").first().fill(day(3))
        await page.waitForTimeout(500)
        await pick(page, 3, "13:00")
        await pick(page, 4, "14:00")
        await shot(page, "time")
        for (const who of ["Hugo Demo", "Ben Demo"]) {
          await page.getByText("Add participants").click()
          await page.waitForTimeout(400)
          await page.getByText(who, { exact: true }).last().click()
          await page.waitForTimeout(400)
        }
        await scrollTo(page.getByText(/^participants/i).last(), 0.3)
        await shot(page, "people")
        await page.getByPlaceholder("What is the Activity for?").fill("Plan the January client visits")
        await scrollTo(page.getByText(/^purpose/i).last(), 0.45)
        await shot(page, "purpose")
        await button(page, "Send request").click()
        await page.waitForTimeout(6500)
        await pressDay(page, 3)
        await page.waitForTimeout(700)
        await shot(page, "sent")
      },
    },
    "help-calendar-filters": {
      number: "6.3",
      title: "How do I show only what I need?",
      level: "basic",
      action: { label: "Open the Calendar", to: "/calendar" },
      steps: [
        "On the Calendar, press Filters.",
        "Under Layers, choose what to show, like Activities, Time Off or Holidays.",
        "Under Activity Type, choose the kinds you want.",
        "Under People, tick Only me, a department, or a person.",
        "Press Done. The Calendar shows only those.",
      ],
      lines: [
        { text: "Too much on the Calendar? Show only what you need.", pause: 0.5, do: [{ show: "month" }] },
        { text: "Tap Filters.", do: [{ tap: "Filters", then: "filters", how: "up", on: "Filters", look: "Layers" }] },
        { text: "Layers are the kinds of things: Activities, time off, due dates, and holidays.", do: [{ ring: ["Layers", "Holidays*"], on: "kinds", pad: 10 }] },
        { text: "Under People, tick Only me, a whole department, or one person.", do: [{ show: "me", on: "Only", look: "Only me" }, { ring: "Only me", on: "me", up: 1, pad: 6 }] },
        { text: "Tap Done. Now Ana sees only her own days.", do: [{ tap: "Done", then: "mine", how: "down", on: "Done" }] },
        { text: "The number on Filters reminds you that some things are hidden.", pause: 1, do: [{ ring: "Filters*", on: "number", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/calendar", "My Activities")
        await shot(page, "month")
        await button(page, /Filters/).click()
        await page.getByText("Only me").waitFor()
        await page.waitForTimeout(500)
        await shot(page, "filters")
        await page.getByRole("checkbox", { name: "Only me" }).click()
        await page.waitForTimeout(500)
        await shot(page, "me")
        await button(page, "Done").click()
        await page.waitForTimeout(1200)
        await shot(page, "mine")
      },
    },
    "help-my-activities": {
      number: "6.4",
      title: "Where are my meetings?",
      level: "basic",
      action: { label: "Open the Calendar", to: "/calendar" },
      steps: [
        "On the Calendar, press My Activities.",
        "It lists every Activity that you filed, lead, or are invited to, with its status.",
        "Press Edit to change one, or Cancel to call it off.",
      ],
      lines: [
        { text: "You filed a meeting, and you want to find it again.", pause: 0.4, do: [{ show: "month" }] },
        { text: "You don't have to look through the days. Tap My Activities.", do: [{ tap: "My Activities", then: "list", how: "up", on: "My" }] },
        { text: "Here is every one that you filed, lead, or are invited to, with its date and status.", do: [{ ring: "Product demo*", on: "every", up: 2, pad: 6 }] },
        { text: "Plans changed? Tap Edit to move it, or Cancel to call it off.", pause: 1, do: [{ ring: "first:Edit", on: "Edit", pad: 6 }, { ring: "first:Cancel", on: "Cancel", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/calendar", "My Activities")
        await shot(page, "month")
        await button(page, /My Activities/).click()
        await page.getByText("Product demo for Sample Harbor").last().waitFor()
        await page.waitForTimeout(700)
        await shot(page, "list")
      },
    },
  },
}
