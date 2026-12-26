import { closingSteps, icon, oneByOne } from "../art"
import { EASE } from "../stage"
import cover from "./cover.webp"
import recording from "./recording.json?url"
import script from "./script.json"
import voice from "./voice.mp3?url"

const DAYS = [
  ["Tue", 23],
  ["Wed", 24],
  ["Thu", 25, "Holiday"],
  ["Fri", 26, "Holiday"],
  ["Sat", 27, "Rest day"],
  ["Sun", 28, "Rest day"],
  ["Mon", 29],
  ["Tue", 30],
]
const day = ([name, date, off]) =>
  `<div class="day${off === "Rest day" ? " r" : ""}">${name}<b>${date}</b>${off ? `<u>${off}<b>${date}</b></u>` : ""}</div>`

export default {
  id: "holidays-in-leave",
  title: "Holidays no longer use up your leave",
  who: "New for everyone",
  bg: "#c92a2f",
  ink: "#ffffff",
  action: { label: "Open My Requests", to: "/offsets" },
  steps: [
    "Open My Requests and tap File Time Off / Overtime.",
    "Choose Leave, then Date range, then the kind of leave.",
    "Set your first day and your last day. Holidays and rest days drop out by themselves.",
    "Write your reason and tap File leave.",
  ],
  cover,
  recording,
  voice,
  script,
  play({ start, finish, art, phone, camera, show, tap, ring, find, animate }) {
    // A week in March, and the days that stop counting
    const week = art(`<div class="card">March 2027<div class="days">${DAYS.map(day).join("")}</div></div>`, 0.1, start(2) - 0.1)
    oneByOne(animate, week.querySelectorAll(".day"), 0.3, 0.1)
    oneByOne(animate, week.querySelectorAll(".day:not(.r) u"), start(1) + 0.9, 0.25)
    oneByOne(animate, week.querySelectorAll(".day.r u"), start(1) + 3.2, 0.2)

    // My Requests, then the form
    phone({ enter: start(2) - 0.25 })
    show("list", 0)
    camera(start(2) + 1.2, 1, 195, 150, 2.6, 900)
    tap("list", /^\W*File Time Off/, start(2) + 3)
    show("form", start(2) + 3.25, "up")
    camera(start(3) - 0.5, 0.9, 195, 210, 2.7, 960)
    tap("form", /^Leave$/, start(3) + 0.45)
    show("leave", start(3) + 0.65)
    tap("leave", /^Date range$/, start(3) + 1.5)
    show("range", start(3) + 1.7)
    tap("range", /^Select category/, start(3) + 3)
    show("kinds", start(3) + 3.2)
    tap("kinds", /^Vacation Leave$/, start(3) + 4.6)
    show("vacation", start(3) + 4.8)

    // First day, last day
    camera(start(4) - 0.4, 0.9, 195, 420, 2.7, 960)
    tap("vacation", "input[type=date]", start(4) + 1.6, 0.12)
    show("first-day", start(4) + 2.4)
    tap("first-day", "input[type=date]:nth(1)", start(4) + 3.9, 0.12)
    show("last-day", start(4) + 4.7)

    // What was skipped
    camera(start(5) - 0.3, 1, 195, 545, 2.7, 960)
    show("skipped", start(5) + 1.1)
    const holidays = find("skipped", /^Skipped \(holiday\)/)
    camera(start(5) + 1.3, 1.1, 195, holidays.y + holidays.h / 2, 2.77, 1000)
    ring("skipped", /^Skipped \(holiday/, start(5) + 1.9, start(5) + 4)
    ring("skipped", /^Skipped \(not/, start(5) + 4.1, finish(5) + 0.9)

    // 8 picked, 4 filed
    phone({ out: start(6) - 0.2, back: start(7) - 0.3 })
    const count = art(
      `<div class="nums"><div><b>8</b><small>days picked</small></div>${icon('<path d="M5 12h14M13 6l6 6-6 6"/>')}<div><b>4</b><small>days filed</small></div></div>`,
      start(6) - 0.15,
      start(7) - 0.25,
    )
    const [picked, arrow, filed] = count.querySelectorAll(".nums>*")
    animate(picked, [{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "none" }], start(6), 0.5, EASE.back)
    animate(picked, [{ opacity: 1 }, { opacity: 0.45 }], start(6) + 1.7, 0.4)
    animate(arrow, [{ opacity: 0, transform: "translateX(-80px)" }, { opacity: 1, transform: "none" }], start(6) + 1.2, 0.4, EASE.out)
    animate(filed, [{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "none" }], start(6) + 1.6, 0.6, EASE.back)

    // Reason, send, and who has it
    show("reason", start(7) - 0.3)
    camera(start(7) - 0.3, 0.01, 195, 560, 2.6, 960)
    camera(start(7) + 1, 0.9, 195, 660, 2.7, 1000)
    tap("reason", /^File leave$/, start(7) + 2.1)
    show("filed", start(7) + 3.7, "down")
    camera(start(7) + 3.6, 0.5, 195, 240, 2.6, 900)
    camera(start(8) - 0.3, 0.9, 195, 400, 2.77, 960)
    ring("filed", /^WAITING ON/i, start(8) + 0.7, finish(8) + 0.8, { pad: 8 })

    phone({ out: start(9) - 0.2 })
    closingSteps(
      { art, animate },
      ["Pick your first day", "Pick your last day", "The ERP does the rest"],
      start(9) - 0.1,
      [1.2, 2.2, 3.5].map((t) => start(9) + t),
    )
  },
}
