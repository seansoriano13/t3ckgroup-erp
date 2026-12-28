import { captionsFor } from "./captions"
import stageCss from "./stage.css?inline"

/**
 * Draws one release reel. A reel is not a video: it is recorded ERP screens (HTML and the CSS they
 * use) moved by paused Web Animations, so any moment can be shown by setting its time. ReelViewer
 * owns the clock and the sound; this only answers `draw(seconds)`.
 *
 * The picture is 1080 by 1920 units, scaled to its box. It lives in a shadow root so the recorded
 * CSS and the app's own never touch each other.
 *
 * How to write a reel's `play`: docs/release-reels.md.
 */

// A hair under 1: a phone that is fully opaque lets Chrome skip what is behind it, which leaves black corners.
const SEEN = 0.999
export const EASE = {
  out: "cubic-bezier(.16,1,.3,1)",
  move: "cubic-bezier(.55,.05,.15,1)",
  back: "cubic-bezier(.3,1.5,.5,1)",
}
const PHONE = { width: 390, height: 844 }
const ENTER = { up: ["translateY(30%)", 0.34], down: ["translateY(-6%)", 0.3], side: ["translateX(100%)", 0.5] }

const make = (tag, className, html = "") => {
  const el = document.createElement(tag)
  if (className) el.className = className
  el.innerHTML = html
  return el
}

/** An SVG path of a box with rounded corners: the hole a ring leaves in the dimmed screen. */
const roundedBox = (x, y, w, h, corner) => {
  const r = Math.min(corner, w / 2, h / 2)
  const arc = (dx, dy) => `a${r} ${r} 0 0 1 ${dx} ${dy}`
  return `M${x + r} ${y}h${w - 2 * r}${arc(r, r)}v${h - 2 * r}${arc(-r, r)}h${2 * r - w}${arc(-r, -r)}v${2 * r - h}${arc(r, -r)}z`
}

const shadowOf = (host) => host.shadowRoot ?? host.attachShadow({ mode: "open" })

export async function createStage(host, reel, recording) {
  const animations = []
  const screenOrder = [] // [seconds, screen, z]
  // A box of its own, so taking down a stage that finished late never clears the one that replaced it.
  const root = make("div")
  shadowOf(host).append(root)
  root.innerHTML =
    `<style>${stageCss}</style><div class="stage" style="color:${reel.ink}"><div class="bg" style="background:${reel.bg}"></div>` +
    `<div class="arts"></div><div class="phone"><div class="erp"></div><div class="marks"></div></div>` +
    `<div class="top" style="background:linear-gradient(${reel.bg} 94%,${reel.bg}00)"></div><div class="chips"></div><div class="caption"></div></div>`
  const $ = (selector) => root.querySelector(selector)
  const stage = $(".stage")
  const phoneEl = $(".phone")
  const marks = $(".marks")
  const caption = $(".caption")

  const erp = shadowOf($(".erp"))
  erp.innerHTML =
    `<style>${recording.css}\n:host{display:block;font-family:"Plus Jakarta Sans",sans-serif;color:var(--foreground);text-align:left}` +
    `.screen{position:absolute;inset:0;overflow:hidden;background:var(--background);opacity:0;transform:translateZ(0)}` +
    `.B{position:absolute!important;inset:0;height:844px!important;min-height:0!important;overflow:hidden!important}` +
    `.screen *{caret-color:#0000!important;transition:none!important;scrollbar-width:none;will-change:auto!important;backdrop-filter:none!important}</style>` +
    Object.entries(recording.screens)
      .map(([name, html]) => `<div class="screen" data-name="${name}" inert>${html}</div>`)
      .join("")
  const screens = [...erp.querySelectorAll(".screen")]
  const screenNamed = Object.fromEntries(screens.map((s) => [s.dataset.name, s]))
  erp.querySelectorAll("[data-st]").forEach((el) => (el.scrollTop = Number(el.dataset.st)))
  await Promise.all([...root.querySelectorAll("img"), ...erp.querySelectorAll("img")].map((img) => img.decode?.().catch(() => {})))

  /* ---------------------------------------------------------------- what a reel's `play` is given */

  const animated = new Map() // element -> the properties an earlier animation already holds
  const animate = (el, keyframes, at, dur, easing = "ease") => {
    if (!el) return
    const props = Object.keys(Object.assign({}, ...keyframes))
    const held = animated.get(el) ?? new Set()
    // The first animation of a property also sets it before it starts; later ones must not.
    const fill = props.some((p) => held.has(p)) ? "forwards" : "both"
    props.forEach((p) => held.add(p))
    animated.set(el, held)
    const animation = el.animate(keyframes, { delay: Math.max(0, at) * 1000, duration: dur * 1000, easing, fill })
    animation.pause()
    animations.push(animation)
  }

  /** The box of a thing on a screen, by CSS selector (":nth(1)" allowed) or by its text. A list gives the box around them all. */
  const find = (name, what, up = 0) => {
    if (Array.isArray(what)) {
      const boxes = what.map((one) => find(name, one, up))
      const x = Math.min(...boxes.map((b) => b.x))
      const y = Math.min(...boxes.map((b) => b.y))
      return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }
    }
    const screen = screenNamed[name]
    const visible = (el) => el.getBoundingClientRect().width > 0
    let el
    if (typeof what === "string") {
      const nth = /^(.*):nth\((\d+)\)$/.exec(what)
      el = [...(screen?.querySelectorAll(nth ? nth[1] : what) ?? [])].filter(visible)[nth ? Number(nth[2]) : 0]
    } else {
      const says = (e) => what.test((e.textContent || "").trim()) && visible(e)
      el = [...(screen?.querySelectorAll("*") ?? [])].filter((e) => says(e) && ![...e.children].some(says)).at(what.first ? 0 : -1)
    }
    if (!el) {
      console.warn(`Reel ${reel.id}: nothing on screen ${name} matches ${what}`)
      return { x: 195, y: 420, w: 40, h: 40 }
    }
    for (; up > 0 && el.parentElement; up--) el = el.parentElement
    const box = el.getBoundingClientRect()
    const from = screen.getBoundingClientRect()
    const zoom = from.width / PHONE.width
    return { x: (box.left - from.left) / zoom, y: (box.top - from.top) / zoom, w: box.width / zoom, h: box.height / zoom }
  }

  let z = 1
  let firstScreen = null
  const show = (name, at, how) => {
    const screen = screenNamed[name]
    if (!screen) return console.warn(`Reel ${reel.id}: no screen ${name}`)
    if (at === 0 && !how) {
      firstScreen = screen
      return animate(screen, [{ opacity: 1 }, { opacity: 1 }], 0, 0.01)
    }
    screenOrder.push([at, screen, ++z])
    const enter = ENTER[how]
    if (!enter) return animate(screen, [{ opacity: 0 }, { opacity: 1 }], at, 0.16)
    return animate(screen, [{ opacity: how === "side" ? 1 : 0, transform: enter[0] }, { opacity: 1, transform: "none" }], at, enter[1], EASE.out)
  }

  let where = "translate(121px,560px) scale(2.150)"
  /** Moves the camera: phone point (x, y) goes to height `to` in the picture, `zoom` times its size. */
  const camera = (at, dur, x, y, zoom, to, easing = EASE.move) => {
    const next = `translate(${(540 - x * zoom).toFixed(1)}px,${(to - y * zoom).toFixed(1)}px) scale(${zoom})`
    animate(phoneEl, [{ transform: where }, { transform: next }], at, dur, easing)
    where = next
  }
  /** The phone slides in, and can step aside (`out`) for a graphic and come back (`back`). */
  const phone = ({ enter, out, back }) => {
    if (enter !== undefined) {
      animate(phoneEl, [{ transform: "translate(121px,2000px) scale(2.150)" }, { transform: where }], enter, 0.75, EASE.out)
      animate(phoneEl, [{ opacity: 0 }, { opacity: SEEN }], enter, 0.15)
    }
    if (out !== undefined) animate(phoneEl, [{ opacity: SEEN }, { opacity: 0 }], out, 0.25)
    if (back !== undefined) animate(phoneEl, [{ opacity: 0 }, { opacity: SEEN }], back, 0.25)
  }

  const art = (html, enter, out) => {
    const el = make("div", "art", html)
    $(".arts").append(el)
    animate(el, [{ opacity: 0 }, { opacity: 1 }], enter, 0.25)
    if (out !== undefined) animate(el, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-160px)" }], out, 0.3, "ease-in")
    return el
  }

  const tap = (name, what, at, across = 0.5) => {
    const box = find(name, what)
    const el = make("i", "tap")
    Object.assign(el.style, { left: `${box.x + box.w * across}px`, top: `${box.y + box.h / 2}px` })
    marks.append(el)
    animate(
      el,
      [
        { opacity: 0, transform: "scale(2.200)" },
        { opacity: 1, transform: "scale(1)", offset: 0.45 },
        { opacity: 1, transform: "scale(.720)", offset: 0.62 },
        { opacity: 0, transform: "scale(1.500)" },
      ],
      at - 0.45,
      0.95,
    )
  }

  /** A ring around something, with the rest of the screen dimmed. */
  const ring = (name, what, at, out, { pad = 6, up = 0 } = {}) => {
    const box = find(name, what, up)
    const left = Math.max(3, box.x - pad)
    const top = box.y - pad
    const width = Math.min(box.w + pad * 2, 384)
    const height = box.h + pad * 2
    const ringEl = make("i", "ring")
    Object.assign(ringEl.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
    const dim = make("i", "dim")
    dim.style.clipPath = `path(evenodd, "M0 0H390V844H0Z ${roundedBox(left + 1, top + 1, width - 2, height - 2, 11)}")`
    marks.append(dim, ringEl)
    for (const el of [dim, ringEl]) {
      animate(el, [{ opacity: 0 }, { opacity: 1 }], at, 0.25)
      animate(el, [{ opacity: 1 }, { opacity: 0 }], out, 0.25)
    }
  }

  /** Whose phone this is. */
  const person = (name, color, at, out) => {
    const el = make("div", "chip")
    const initial = make("i")
    initial.style.background = color
    initial.textContent = name[0]
    el.append(initial, name)
    $(".chips").append(el)
    animate(el, [{ opacity: 0, transform: "translateX(-120px)" }, { opacity: 1, transform: "none" }], at, 0.4, EASE.back)
    animate(el, [{ opacity: 1 }, { opacity: 0 }], out, 0.25)
  }

  const { lines, end } = reel.script
  const start = (i) => lines[i].at
  const finish = (i) => lines[i].at + lines[i].dur
  reel.play({ start, finish, art, phone, camera, show, tap, ring, person, find, animate })
  await Promise.all([...root.querySelectorAll(".arts img")].map((img) => img.decode?.().catch(() => {})))

  /* ---------------------------------------------------------------- showing one moment */

  const captions = captionsFor(lines)
  let shownCaption = -2
  let words = []

  const drawCaption = (t) => {
    let now = -1
    captions.forEach((c, i) => {
      if (t >= c[0].at - 0.12) now = i
    })
    if (now !== shownCaption) {
      shownCaption = now
      const line = make("div")
      words = (captions[now] ?? []).map((w) => {
        const span = make("span")
        span.textContent = w.text
        line.append(span, " ")
        return span
      })
      caption.replaceChildren(line)
    }
    captions[now]?.forEach((w, i) => words[i].classList.toggle("said", t >= w.at - 0.06))
  }

  /** Only the screen on show, and the one it slides over, is drawn: that is what keeps a slow phone smooth. */
  const drawScreens = (t) => {
    let top = firstScreen
    let under = null
    for (const [at, screen, order] of screenOrder) {
      if (t < at) continue
      screen.style.zIndex = order
      under = t < at + 0.6 ? top : null
      top = screen
    }
    for (const screen of screens) {
      const visibility = screen === top || screen === under ? "" : "hidden"
      if (screen.style.visibility !== visibility) screen.style.visibility = visibility
    }
  }

  const draw = (t, { jumped = false } = {}) => {
    const ms = Math.max(0, t * 1000 - 1)
    for (const animation of animations) animation.currentTime = ms
    if (jumped) for (const [, screen] of screenOrder) screen.style.zIndex = 0
    drawScreens(t)
    drawCaption(t)
  }

  const fit = (width, height) => {
    const scale = width / 1080 || 0.3
    const spare = Math.max(0, Math.min((height - 1920 * scale) * 0.3, 70))
    stage.style.transform = `translateY(${spare}px) scale(${scale})`
  }

  draw(0, { jumped: true })
  return {
    end,
    draw,
    fit,
    destroy() {
      animations.forEach((a) => a.cancel())
      root.remove()
    },
  }
}
