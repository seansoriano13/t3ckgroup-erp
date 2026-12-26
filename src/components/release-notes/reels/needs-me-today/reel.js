import { closingSteps } from "../art"
import { EASE } from "../stage"
import cover from "./cover.webp"
import recording from "./recording.json?url"
import script from "./script.json"
import voice from "./voice.mp3?url"

export default {
  id: "needs-me-today",
  title: "What needs you today, in one place",
  who: "New for everyone",
  bg: "#17151a",
  ink: "#ffffff",
  action: { label: "Open my Dashboard", to: "/" },
  steps: [
    "Open the Dashboard. Needs me today is at the top.",
    "Tap a box to go straight to that list.",
    "Finish each one until it says nothing is waiting on you.",
  ],
  cover,
  recording,
  voice,
  script,
  play({ start, finish, art, phone, camera, show, tap, ring, person, find, animate }) {
    // Things pile up
    const pile = art(
      '<div class="pile"><div>Tasks to grade<b>4</b></div><div>Leave to approve<b>1</b></div><div>Memos to sign<b>1</b></div></div>',
      0.05,
      start(1) - 0.1,
    ).querySelectorAll(".pile div")
    const from = ["translateX(-300px) rotate(-6deg)", "translateX(300px) rotate(6deg)", "translateX(-300px) rotate(-6deg)"]
    const rest = ["rotate(-2deg)", "rotate(1.5deg)", "rotate(-1deg)"]
    ;[0.2, 1.3, 2.5].forEach((t, i) =>
      animate(pile[i], [{ opacity: 0, transform: from[i] }, { opacity: 1, transform: rest[i] }], t, 0.55, EASE.back),
    )

    // The boxes on a head's Dashboard
    phone({ enter: start(1) - 0.25 })
    show("dashboard", 0)
    person("Hugo, department head", "#245a8d", start(2) + 1.4, start(5) - 0.4)
    camera(start(1) + 1.6, 1.1, 195, find("dashboard", /^Needs me today$/).y + 60, 2.77, 960)
    ring("dashboard", /^Needs me today$/, start(1) + 2.4, finish(1) + 0.7, { pad: 8, up: 1 })
    ring("dashboard", /^Tasks to grade/, start(2) + 3.3, start(2) + 4.8, { pad: 0, up: 2 })
    ring("dashboard", /^Time off and overtime/, start(2) + 4.9, finish(2) + 0.6, { pad: 0, up: 2 })

    // To the list, and one task
    tap("dashboard", /^Tasks to grade/, start(3) + 0.4)
    show("list", start(3) + 0.7, "side")
    camera(start(3) + 0.7, 1, 195, 330, 2.5, 960)
    tap("list", /^Follow up with Sample Clinic$/, start(4) + 0.2)
    show("task", start(4) + 0.4, "up")
    camera(start(4) + 0.3, 0.8, 195, 300, 2.6, 960)
    camera(start(4) + 2.9, 1.1, 195, 680, 2.77, 1000)
    tap("task", /^5$/, start(4) + 4.1)
    show("graded", start(4) + 4.35)

    // Everyone else's boxes, and an empty day
    person("Ana, not a head", "#c92a2f", start(5) - 0.2, start(6) - 0.2)
    show("ana", start(5) - 0.3, "side")
    camera(start(5) - 0.3, 0.9, 195, find("ana", /^Needs me today$/).y + 60, 2.77, 960)
    ring("ana", /^Memos to sign/, start(5) + 2.4, finish(5) + 0.8, { pad: 0, up: 2 })
    show("nothing", start(6) - 0.1)
    camera(start(6), 0.7, 195, find("nothing", /^Nothing is waiting on you/).y, 2.77, 960)
    ring("nothing", /^Nothing is waiting on you/, start(6) + 1.1, finish(6) + 0.9, { pad: 8 })

    phone({ out: start(7) - 0.2 })
    closingSteps(
      { art, animate },
      ["Open your Dashboard", "Clear the boxes", "Carry on with your day"],
      start(7) - 0.1,
      [0.3, 1.9, 3.1].map((t) => start(7) + t),
    )
  },
}
