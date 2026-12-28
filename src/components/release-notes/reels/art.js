/** Graphics more than one reel uses, as HTML for `art()`. Their looks are in stage.css. */
import { EASE } from "./stage"

export const icon = (paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`

/** The last picture of a reel: the steps to remember. `times` are when each arrives. */
export function closingSteps({ art, animate }, steps, at, times) {
  const el = art(`<div class="steps">${steps.map((s, i) => `<div><i>${i + 1}</i>${s}</div>`).join("")}</div>`, at)
  el.querySelectorAll(".steps div").forEach((step, i) =>
    animate(step, [{ opacity: 0, transform: "translateY(60px)" }, { opacity: 1, transform: "none" }], times[i], 0.5, EASE.out),
  )
}

/** Things that arrive one after another. */
export const oneByOne = (animate, els, at, gap) =>
  [...els].forEach((el, i) => animate(el, [{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "none" }], at + i * gap, 0.4, EASE.back))
