import { button } from "../screen.mjs"
import { seed } from "../seed.mjs"

export const REEL = "facilities-report"
/** The reel on show: the others wait above and below it. */
export const onShow = (page) => page.locator(`[data-reel="${REEL}"]`)
/** Opens a reel and holds it still at `seconds`, so every picture of it shows a full screen. */
export async function openReel(page, seconds = 9) {
  await page.waitForTimeout(3000)
  const bar = await onShow(page).getByRole("slider").boundingBox()
  await page.mouse.click(bar.x + (bar.width * seconds) / 45, bar.y + bar.height / 2)
  await page.waitForTimeout(400)
  const box = page.viewportSize()
  await page.mouse.click(box.width / 2, box.height / 3)
  await page.waitForTimeout(600)
}

export default {
  seed,
  tutorials: {
    "help-watch-reels": {
      number: "11.1",
      title: "Where do I see what's new in the ERP?",
      level: "basic",
      action: { label: "Open Release Notes", to: "/release-notes" },
      steps: [
        "Open Release Notes in the side menu. The reels are at the top.",
        "Press a reel. It plays with captions, so you don't need the sound.",
        "Press the speaker at the top to turn the voice on or off.",
        "Tap the reel to pause it. Swipe up for the next one.",
        "Below the reels, every change is written down too, by area.",
      ],
      lines: [
        { text: "Something in the ERP looks different? Find out in under a minute.", pause: 0.5, do: [{ show: "notes" }] },
        { text: "Open Release Notes. Each reel shows one change.", do: [{ ring: "Watch what's new", on: "reel", up: 2, pad: 4 }] },
        { text: "Tap one to play it. It has captions, so you can watch without sound.", do: [{ tap: "Spotted a mess*", then: "reel", how: "up", on: "Tap" }, { wide: true, on: "captions" }] },
        { text: "Want the voice? Tap the button at the top.", do: [{ ring: "Tap for sound", on: "button", up: 1, pad: 6 }] },
        { text: "Tap to pause. Swipe up for the next one.", do: [{ wide: true, on: "Swipe" }] },
        { text: "Rather read? Every change is written below the reels.", pause: 1, do: [{ show: "written", how: "down", on: "read" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/release-notes", "Watch what's new")
        await page.waitForTimeout(1200)
        await shot(page, "notes")
        await page.evaluate(() => {
          const shelf = document.querySelector("section[aria-label=\"Watch what's new\"]")
          let box = shelf.parentElement
          while (box && !(box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
          ;(box ?? document.scrollingElement).scrollTop += shelf.getBoundingClientRect().bottom - 70
        })
        await page.waitForTimeout(500)
        await shot(page, "written")
        const reel = await open("ana", `/release-notes?reel=${REEL}`, "ERP updates")
        await openReel(reel)
        await shot(reel, "reel")
      },
    },
    "help-reel-actions": {
      number: "11.2",
      title: "Can I save a reel, share it, or ask about it?",
      level: "basic",
      action: { label: "Open Release Notes", to: "/release-notes" },
      steps: [
        "Save keeps the reel for later. Saved reels have their own tab on Release Notes.",
        "Comment lets you ask a question everyone can see. Type @ to mention someone.",
        "Share sends the reel to coworkers, or copies its link.",
        "Steps shows the same thing in writing.",
      ],
      lines: [
        { text: "The buttons beside a reel do more than you'd think.", pause: 0.5, do: [{ show: "reel" }] },
        { text: "Save keeps it for later. Find it again on Release Notes, under Saved.", do: [{ ring: "Save", on: "Save", pad: 4 }] },
        { text: "Comment is where everyone talks about the change. Type the at sign to mention someone.", do: [{ tap: "Comment", then: "comments", on: "Comment" }] },
        { text: "Share sends it to a coworker, inside the ERP.", do: [{ show: "reel", how: "down", on: "Share" }, { ring: "Share", on: "sends", pad: 4 }] },
        { text: "And Steps gives you the same thing in writing.", pause: 1, do: [{ tap: "Steps", then: "steps", on: "Steps", look: "The steps" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", `/release-notes?reel=${REEL}`, "ERP updates")
        await openReel(page)
        await shot(page, "reel")
        await button(onShow(page), /^Comment/).click()
        await page.waitForTimeout(1200)
        await shot(page, "comments")
        const again = await open("ana", `/release-notes?reel=${REEL}`, "ERP updates")
        await openReel(again)
        await button(onShow(again), /Steps/).click()
        await again.waitForTimeout(700)
        await shot(again, "steps")
      },
    },
  },
}
