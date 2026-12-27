/**
 * Records ERP phone screens for a release reel (docs/release-reels.md). A recording is not a
 * picture: it is each screen's HTML plus only the CSS those screens use, so a whole reel is about
 * 100 KB on the wire and stays sharp when the camera moves in.
 *
 *   const rec = await openRecorder()
 *   const page = await rec.signIn("ana")
 *   await page.goto(rec.url + "/facilities")
 *   await rec.shot(page, "list")
 *   await rec.save("facilities-report")   // writes reels/facilities-report/recording.json
 *
 * It refuses any address that is not this computer, and a local database that holds anyone but the
 * made-up people (cast.mjs): real names and records must never be recorded, the repo is public.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "@playwright/test"
import { findPrivate } from "../lib/publicText.mjs"
import { DEMO_PASSWORD, LOCAL_API, assertOnlyDemoPeople, demoEmail } from "./cast.mjs"

export const REELS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../src/components/release-notes/reels")
export const TUTORIALS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../src/components/help/tutorials")
/** Help tutorials are drawn like reels, but live beside the help page. */
export const folderOf = (id) => join(id.startsWith("help-") ? TUTORIALS_DIR : REELS_DIR, id)
const PHONE = { width: 390, height: 844 }
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/

/** `REEL_CHROMIUM` names a Chromium to use when Playwright's own is not installed. */
export const launch = (options = {}) =>
  chromium.launch({ executablePath: process.env.REEL_CHROMIUM || undefined, args: ["--hide-scrollbars", "--disable-dev-shm-usage"], ...options })

/* c8 ignore start -- runs inside the page */
/** The page as it stands: its HTML with what was typed, scrolled and drawn, and every CSS rule that applies at phone size. */
async function readPage() {
  const rules = []
  const properties = []
  const add = (wrappers, rule) => {
    if (rule instanceof CSSStyleRule) {
      const nested = [...rule.cssRules]
        .map((inner) => {
          if (!(inner instanceof CSSMediaRule)) return inner.cssText
          const applies = matchMedia(inner.conditionText).matches && !/hover/.test(inner.conditionText)
          return applies ? [...inner.cssRules].map((r) => r.cssText).join("") : ""
        })
        .join("")
      if (!/:(hover|active)/.test(rule.selectorText)) rules.push([wrappers, `${rule.selectorText}{${rule.style.cssText}${nested}}`])
    } else if (rule instanceof CSSMediaRule) {
      if (matchMedia(rule.conditionText).matches && !/hover|print/.test(rule.conditionText)) for (const r of rule.cssRules) add(wrappers, r)
    } else if (rule instanceof CSSSupportsRule) {
      if (CSS.supports(rule.conditionText)) for (const r of rule.cssRules) add(wrappers, r)
    } else if (rule instanceof CSSLayerBlockRule) {
      for (const r of rule.cssRules) add([...wrappers, `@layer ${rule.name}`], r)
    } else if (rule instanceof CSSLayerStatementRule) {
      rules.push([wrappers, rule.cssText])
    } else if (rule instanceof CSSContainerRule) {
      const query = rule.containerQuery ?? rule.conditionText.replace(rule.containerName ?? "", "")
      for (const r of rule.cssRules) add([...wrappers, `@container ${rule.containerName ?? ""} ${query}`], r)
    } else if (rule instanceof CSSPropertyRule && rule.initialValue) {
      properties.push([rule.name, rule.initialValue])
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) add([], rule)
    } catch {
      // another site's stylesheet: not readable, and not ours
    }
  }

  const copy = document.body.cloneNode(true)
  const pair = (selector, fn) => {
    const copies = [...copy.querySelectorAll(selector)]
    return Promise.all([...document.body.querySelectorAll(selector)].map((el, i) => fn(el, copies[i])))
  }
  await pair("*", (el, to) => {
    if (el.scrollTop > 0) to.dataset.st = Math.round(el.scrollTop)
  })
  await pair("input,textarea,select", (el, to) => {
    if (el.type === "checkbox" || el.type === "radio") to.toggleAttribute("checked", el.checked)
    else if (el.tagName === "TEXTAREA") to.textContent = el.value
    else to.setAttribute("value", el.value)
  })
  const small = (source, width, height) => {
    const canvas = document.createElement("canvas")
    canvas.width = Math.min(width, 900)
    canvas.height = Math.round((height * canvas.width) / width)
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL("image/webp", 0.8)
  }
  await pair("img", async (el, to) => {
    try {
      const bitmap = await createImageBitmap(await (await fetch(el.src)).blob(), { resizeWidth: Math.min(el.naturalWidth || 360, 360) })
      to.setAttribute("src", small(bitmap, bitmap.width, bitmap.height))
    } catch {
      to.removeAttribute("src")
    }
  })
  copy.querySelectorAll("script,noscript,style,link,iframe,[data-rht-toaster]").forEach((el) => el.remove())
  copy.querySelectorAll("*").forEach((el) => {
    for (const { name } of [...el.attributes]) {
      if (/^(on|data-testid|data-radix|aria-|title$|href$|srcset|autofocus|id$|for$|name$)/.test(name) && !/^aria-(expanded|selected|checked|pressed|invalid|disabled|current|haspopup)$/.test(name)) el.removeAttribute(name)
    }
  })
  return { rules, properties, html: `<div class="B ${document.body.className}">${copy.innerHTML}</div>` }
}

/** Sets up the empty phone that `pack` puts each screen in to compare and trim it. */
function phoneInPage(css) {
  const root = document.querySelector("#phone").attachShadow({ mode: "open" })
  const base = document.createElement("style")
  base.textContent =
    ":host{display:block;color:var(--foreground)}.V{position:absolute;inset:0;overflow:hidden;background:var(--background)}" +
    ".B{position:absolute!important;inset:0;height:844px!important;min-height:0!important;overflow:hidden!important}" +
    ".V *{transition:none!important;animation:none!important;scrollbar-width:none}"
  const style = document.createElement("style")
  style.textContent = css
  const view = document.createElement("div")
  view.className = "V"
  root.append(style, base, view)

  globalThis.put = async (html) => {
    view.innerHTML = html
    view.querySelectorAll("[data-st]").forEach((el) => (el.scrollTop = Number(el.dataset.st)))
    await Promise.all([...view.querySelectorAll("img")].map((img) => img.decode().catch(() => {})))
  }
  // What a screen never shows: rows scrolled out of view (`away`), the insides of icons off the screen, and anything not displayed (`hidden`).
  globalThis.trim = ({ away, hidden }) => {
    if (away) {
      const out = [...view.querySelectorAll("div,li,tr,section,article,button,ul")].filter((el) => {
        const box = el.getBoundingClientRect()
        return el.childNodes.length && box.height > 0 && (box.bottom < -4 || box.top > 848)
      })
      for (const el of out) {
        if (!el.isConnected) continue
        const { width, height } = el.getBoundingClientRect()
        el.style.cssText += `;width:${width}px;height:${height}px;flex:none;box-sizing:border-box`
        el.replaceChildren()
      }
    }
    for (const svg of view.querySelectorAll("svg")) {
      const box = svg.getBoundingClientRect()
      if (!box.width || box.right < 0 || box.left > 390 || box.bottom < 0 || box.top > 844) svg.replaceChildren()
    }
    if (hidden) for (const el of [...view.querySelectorAll("*")]) if (el.isConnected && getComputedStyle(el).display === "none") el.remove()
    return view.innerHTML.replace(/<!--[\s\S]*?-->/g, "")
  }
  globalThis.usedCss = () => {
    const used = (selector) => {
      const plain = selector.replace(/::[\w-]+(\([^)]*\))?/g, "").replace(/:(focus|focus-visible|focus-within|visited|autofill|-webkit-autofill)(?![\w-])/g, "")
      if (/:host|\*/.test(plain)) return true
      try {
        return Boolean(root.querySelector(plain))
      } catch {
        return true
      }
    }
    const walk = (list) => {
      for (let i = list.cssRules.length - 1; i >= 0; i--) {
        const rule = list.cssRules[i]
        if (rule instanceof CSSStyleRule) {
          if (!used(rule.selectorText)) list.deleteRule(i)
        } else if (rule.cssRules && !(rule instanceof CSSKeyframesRule)) {
          walk(rule)
          if (!rule.cssRules.length) list.deleteRule(i)
        }
      }
    }
    walk(style.sheet)
    return [...style.sheet.cssRules].map((rule) => rule.cssText).join("\n")
  }
}
/* c8 ignore stop */

/**
 * Tailwind gives its own variables their starting values with `@property`, which does not work
 * inside a shadow root. Setting them on every element, in the lowest layer, comes to the same.
 */
export function startingValues(properties, css) {
  const used = properties.filter(([name]) => css.includes(`var(${name}`))
  return used.length ? `@layer properties{*,::before,::after{${used.map(([name, value]) => `${name}:${value}`).join(";")}}}\n` : ""
}

/** Phone units in place of the window's, and the page's root and body in place of the app's. */
export function cssForReel(rules) {
  const px = (css) =>
    css
      .replace(/(\d*\.?\d+)(dvh|svh|lvh|vh)\b/g, (_, n) => `${+(n * (PHONE.height / 100)).toFixed(2)}px`)
      .replace(/(\d*\.?\d+)(dvw|svw|lvw|vw)\b/g, (_, n) => `${+(n * (PHONE.width / 100)).toFixed(2)}px`)
  return rules
    .map(([wrappers, text]) => {
      const own = text.replace(/(^|[,\s}])(:root|html)(?=[\s,{.[:>])/g, "$1:host").replace(/(^|[,\s])body(?=[\s,{.[:>])/g, "$1.B")
      return wrappers.reduceRight((inner, wrapper) => `${wrapper}{${inner}}`, px(own))
    })
    .join("\n")
}

/** The picture of something drawn, with its own background and without what lies over it, and without moving the page. Nothing for one that is off the screen. */
async function pictureOf(page, target) {
  const box = await target.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return x + width > 0 && y + height > 0 && x < globalThis.innerWidth && y < globalThis.innerHeight && { x, y, width, height }
  })
  if (!box || !(await target.isVisible())) return null
  await target.evaluate((el) => el.setAttribute("data-shown", ""))
  const alone = await page.addStyleTag({ content: "body *{visibility:hidden!important}[data-shown],:has(>[data-shown]){visibility:visible!important}" })
  const picture = await page.screenshot({ type: "jpeg", quality: 80, clip: box })
  await alone.evaluate((el) => el.remove())
  await target.evaluate((el) => el.removeAttribute("data-shown"))
  return [box, picture.toString("base64")]
}

/** Trims the screens, checks each still looks the same, and writes the reel's recording.json. */
export async function pack(browser, reelId, screens, css) {
  const words = Object.values(screens).join(" ").replace(/<[^>]+>/g, " ")
  const leaks = [...findPrivate(words).map((hit) => hit.value).filter((amount) => /[1-9]/.test(amount)), ...(words.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) ?? []).filter((email) => !email.endsWith("@demo.local"))]
  if (leaks.length) throw new Error(`These must not be in a recording, the repo is public: ${[...new Set(leaks)].join(", ")}`)

  // The dark theme changes the colours that the page's own names point to, so a dark screen needs those names again
  if (Object.values(screens).some((html) => /^<div class="B [^"]*\bdark\b/.test(html))) css = css.replace(/:host(?=\s*[,{])/g, ":host,:where(.B.dark)")

  const page = await browser.newPage({ viewport: PHONE })
  await page.setContent('<style>body{margin:0}</style><div id="phone" style="width:390px;height:844px;position:relative"></div>')
  await page.evaluate(phoneInPage, css)
  const picture = async (html) => {
    await page.evaluate((h) => globalThis.put(h), html)
    return page.screenshot()
  }
  const kept = {}
  for (const [name, html] of Object.entries(screens)) {
    const wanted = await picture(html)
    kept[name] = html
    for (const what of [{ away: true, hidden: true }, { hidden: true }, {}]) {
      await picture(html)
      const smaller = await page.evaluate((w) => globalThis.trim(w), what)
      if ((await picture(smaller)).equals(wanted)) {
        kept[name] = smaller
        break
      }
    }
  }
  await page.evaluate((h) => globalThis.put(h), Object.values(kept).join(""))
  const used = await page.evaluate(() => globalThis.usedCss())
  await page.close()

  const folder = folderOf(reelId)
  mkdirSync(folder, { recursive: true })
  const json = JSON.stringify({ css: used, screens: kept })
  writeFileSync(join(folder, "recording.json"), json)
  console.log(`${reelId}: ${Object.keys(kept).length} screens, ${Math.round(json.length / 1000)} KB before compression`)
}

/**
 * Made-up answers of the server functions that reach outside, like Odoo, for the time of a recording:
 * `functions["odoo-product-search"] = (body) => ({ ... })`. One without an answer here says yes and does nothing.
 */
export const functions = {}

export async function openRecorder({ url = "http://localhost:5173", apiUrl = LOCAL_API, publishableKey = process.env.VITE_SUPABASE_ANON_KEY } = {}) {
  for (const address of [url, apiUrl]) if (!LOCAL.test(address)) throw new Error(`Record only from this computer, not ${address}`)
  await assertOnlyDemoPeople()
  const browser = await launch()
  const seen = new Set()
  let rules = []
  const properties = new Map()
  let screens = {}

  async function newPhone(session) {
    const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true, timezoneId: "Asia/Manila", locale: "en-PH" })
    if (session) await context.addInitScript((s) => localStorage.setItem("t3ckgroup-auth-session", JSON.stringify(s)), session)
    // A Chromium without a screen crashes when a page asks it about dictation; the microphone button still shows.
    await context.addInitScript(() => ["SpeechRecognition", "webkitSpeechRecognition"].forEach((name) => window[name] && (window[name].available = undefined)))
    // Odoo, push and mail are not part of a recording: their functions answer yes and do nothing.
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }
    await context.route(/\/functions\/v1\//, async (route) => {
      const request = route.request()
      const answer = request.method() !== "OPTIONS" && functions[new URL(request.url()).pathname.split("/").pop()]
      let body = {}
      try {
        body = request.postDataJSON() ?? {}
      } catch {
        // not JSON
      }
      await route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify(answer ? await answer(body, request) : { success: true }) })
    })
    await context.route(/\/auth\/v1\/recover/, (route) => route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: "{}" }))
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    return page
  }

  return {
    url,
    browser,
    /** A signed-in phone. Notices on it are off, and nothing outside this computer is reached. */
    async signIn(who) {
      const response = await fetch(`${apiUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: publishableKey, "content-type": "application/json" },
        body: JSON.stringify({ email: demoEmail(who), password: DEMO_PASSWORD }),
      })
      const session = await response.json()
      if (!session.access_token) throw new Error(`Could not sign in as ${who}: ${session.msg ?? session.error_description ?? response.status}`)
      return newPhone(session)
    },
    /** A phone nobody is signed in on. */
    visitor: () => newPhone(),
    /** Records the screen as it stands now, under a name `play` uses. */
    async shot(page, name) {
      await page.waitForTimeout(600)
      // A 3D or drawn canvas has no HTML to keep, and nor has a reel, so its picture is taken instead.
      await page.evaluate(() => document.querySelectorAll("div").forEach((el) => el.shadowRoot && el.setAttribute("data-drawn", "")))
      const drawn = []
      for (const c of await page.locator("canvas, [data-drawn]").all()) drawn.push(await pictureOf(page, c))
      const read = await page.evaluate(readPage)
      let i = 0
      const html = read.html.replace(/<canvas[^>]*>[\s\S]*?<\/canvas>|<div[^>]*data-drawn[^>]*><\/div>/g, () => {
        const [box, data] = drawn[i++] || []
        return box ? `<img alt="" src="data:image/jpeg;base64,${data}" style="display:block;width:${box.width}px;height:${box.height}px">` : ""
      })
      for (const rule of read.rules) {
        const key = JSON.stringify(rule)
        if (seen.has(key)) continue
        seen.add(key)
        rules.push(rule)
      }
      for (const [property, value] of read.properties) properties.set(property, value)
      screens[name] = html
      console.log(`recorded ${name}`)
    },
    /** Writes what was recorded. `more` keeps the browser open and starts on the next one. */
    async save(reelId, { more = false } = {}) {
      const css = cssForReel(rules)
      await pack(browser, reelId, screens, startingValues([...properties], css) + css)
      if (!more) return browser.close()
      this.forget()
    },
    forget() {
      seen.clear()
      rules = []
      screens = {}
    },
    close: () => browser.close(),
  }
}
