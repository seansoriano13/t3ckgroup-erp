import { icon } from "../art"
import { EASE } from "../stage"
import after from "./after.jpg"
import cover from "./cover.webp"
import recording from "./recording.json?url"
import script from "./script.json"
import spill from "./spill.jpg"
import voice from "./voice.mp3?url"

export default {
  id: "facilities-report",
  title: "Spotted a mess? Report it on your phone",
  who: "New for everyone, in Beta",
  bg: "#ffc53d",
  ink: "#17151a",
  action: { label: "Open Facilities", to: "/facilities" },
  steps: [
    "Open Facilities and tap the area.",
    "Tap Needs cleaning.",
    "Add a photo and a note if you like, then tap Send report.",
    "You get a notice when it's clean.",
  ],
  cover,
  recording,
  voice,
  script,
  play({ start, finish, art, phone, camera, show, tap, ring, person, animate }) {
    // The spill
    const photo = art(`<div class="photo"><img src="${spill}" alt=""></div>`, 0.05, start(1) - 0.1).firstElementChild
    animate(photo, [{ transform: "rotate(9deg) scale(.7)" }, { transform: "rotate(-3deg)" }], 0.1, 0.7, EASE.back)
    animate(photo, [{ transform: "rotate(-3deg)" }, { transform: "rotate(-1deg) scale(1.06)" }], 0.8, start(1) - 1, "linear")

    // The page, as a list and as a map
    phone({ enter: start(1) - 0.25 })
    show("list", 0)
    camera(start(1) + 0.9, 3.6, 195, 420, 2.6, 960, "ease-in-out")
    show("map", start(2) + 0.3)
    camera(start(2) + 0.3, 1.8, 195, 600, 2.77, 980)

    // Ana reports it
    show("list", start(3) - 0.3)
    camera(start(3) - 0.3, 0.8, 195, 400, 2.6, 960)
    tap("list", /^Reception$/, start(3) + 3)
    show("area", start(3) + 3.2, "up")
    camera(start(3) + 3.1, 0.6, 195, 170, 2.7, 850)
    tap("area", /^Needs cleaning$/, start(3) + 4.6)
    show("report", start(3) + 4.8)
    camera(start(4) - 0.4, 0.8, 195, 300, 2.7, 960)
    tap("report", /^Choose$/, start(4) + 0.4)
    show("report-photo", start(4) + 0.9)
    show("report-note", start(4) + 2.2)
    tap("report-note", /^Send report$/, finish(4) - 0.5)
    show("reported", finish(4))
    camera(start(5) - 0.5, 0.8, 195, 230, 2.77, 900)
    ring("reported", /^NEEDS CLEANING$/i, start(5) + 0.8, finish(5) + 0.7, { pad: 8 })

    // Gina cleans it
    person("Gina, Facilities staff", "#8a5a00", start(6) + 1.6, start(8) - 0.5)
    show("staff-list", start(6) - 0.3, "side")
    camera(start(6) - 0.4, 0.9, 195, 330, 2.5, 960)
    camera(start(6) + 2, 0.9, 195, 440, 2.7, 960)
    tap("staff-list", /^Reception$/, start(6) + 3.4)
    show("staff-area", start(6) + 3.6, "up")
    camera(start(6) + 3.5, 0.7, 195, 230, 2.7, 960)
    camera(start(7) - 0.3, 0.8, 195, 340, 2.77, 960)
    tap("staff-area", /^Mark clean$/, start(7) + 1.7)
    show("cleaned", start(7) + 1.95)
    camera(start(7) + 1.9, 0.6, 195, 190, 2.77, 850)

    // Ana is told
    person("Ana", "#c92a2f", start(8) - 0.3, start(9) - 0.3)
    show("notice", start(8) - 0.3, "side")
    camera(start(8) - 0.3, 0.8, 195, 230, 2.7, 960)
    ring("notice", /^Cleaned$/, start(8) + 1.3, finish(8) + 0.8, { up: 2 })

    phone({ out: start(9) - 0.2 })
    const clean = art(
      `<div class="photo"><img src="${after}" alt=""></div><div class="stamp" style="color:#fff">${icon('<path d="M4.5 12.5l5 5 10-11"/>')}</div>`,
      start(9) - 0.1,
    )
    animate(clean.children[0], [{ transform: "rotate(-6deg) scale(.8)" }, { transform: "rotate(2deg)" }], start(9), 0.7, EASE.back)
    animate(clean.children[1], [{ opacity: 0, transform: "scale(2)" }, { opacity: 1, transform: "none" }], start(9) + 1.1, 0.45, EASE.back)
  },
}
