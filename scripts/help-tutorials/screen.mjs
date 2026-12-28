/** Short names for what a recording presses. */
export const button = (page, name) => page.getByRole("button", { name }).first()
export const inWindow = (page) => page.locator("[role=dialog]").last()
/** The menu behind the + at the top of every page. */
export const plus = (page) => page.locator("header").getByRole("button", { name: /create|new/i }).first()
/** The button that opens the side menu on a phone. */
export const menu = (page) => page.locator("header button").first()
/** Waits for the green notice of a save, then for it to go. */
export async function saved(page, words = /success/i) {
  const notice = page.getByText(words).first()
  await notice.waitFor()
  await notice.waitFor({ state: "hidden", timeout: 9000 }).catch(() => {})
}
/** Brings something to `place` of the way down the window it scrolls in. */
export const scrollTo = (target, place = 0.4) =>
  target.evaluate((el, at) => {
    let box = el.parentElement
    while (box && !(box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    box ??= document.scrollingElement
    const from = box === document.scrollingElement ? 0 : box.getBoundingClientRect().top
    box.scrollTop += el.getBoundingClientRect().top - from - box.clientHeight * at
  }, place)

const DRAWN = {
  tower: `<rect width="900" height="700" fill="#cfe3f2"/><rect y="560" width="900" height="140" fill="#a9b7a0"/><rect x="300" y="120" width="300" height="450" fill="#7d8ea6"/>${Array.from({ length: 24 }, (_, i) => `<rect x="${330 + (i % 4) * 64}" y="${150 + Math.floor(i / 4) * 66}" width="40" height="42" rx="4" fill="#f4e7b8"/>`).join("")}<path d="M280 120h340l-30-46H310z" fill="#59677d"/>`,
  roof: `<rect width="900" height="700" fill="#e7eef4"/><path d="M0 420L450 160 900 420V700H0z" fill="#8a96a8"/><path d="M0 420L450 160 900 420" fill="none" stroke="#5c6778" stroke-width="18"/><path d="M150 560h600" stroke="#e0a100" stroke-width="22"/><circle cx="210" cy="560" r="26" fill="#c92a2f"/><circle cx="690" cy="560" r="26" fill="#c92a2f"/>`,
  spill: `<rect width="900" height="700" fill="#d8c3a5"/>${Array.from({ length: 7 }, (_, i) => `<path d="M0 ${i * 110}h900" stroke="#c3ab89" stroke-width="5"/>`).join("")}<path d="M260 380c-40-120 120-190 230-150 130-60 260 30 220 150 40 120-120 170-220 130-120 50-250-10-230-130z" fill="#6b4226" opacity=".85"/><path d="M640 210l90-60 60 90-90 60z" fill="#fff" stroke="#b9b2a6" stroke-width="8"/>`,
  person: `<rect width="700" height="700" fill="#ffd9b8"/><circle cx="350" cy="285" r="120" fill="#a86b45"/><path d="M225 270c-10-130 70-180 130-178 90 0 140 80 122 190-20-70-70-96-130-96-62 0-104 28-122 84z" fill="#2b2320"/><path d="M110 700c10-170 120-250 240-250s230 80 240 250z" fill="#0f766e"/>`,
  sea: `<rect width="1200" height="500" fill="#f9c58d"/><circle cx="860" cy="230" r="90" fill="#fff1c9"/><path d="M0 300q150-50 300 0t300 0 300 0 300 0V500H0z" fill="#2f7f95"/><path d="M0 380q150-40 300 0t300 0 300 0 300 0V500H0z" fill="#21637a"/>`,
}
/** A made-up picture to attach, as Playwright's `setInputFiles` takes it. */
export async function picture(page, kind, name = `${kind}.jpg`) {
  const [, width, height] = /<rect width="(\d+)" height="(\d+)"/.exec(DRAWN[kind])
  const paper = await page.context().browser().newPage({ viewport: { width: Number(width), height: Number(height) } })
  await paper.setContent(`<style>body{margin:0}</style><svg width="${width}" height="${height}">${DRAWN[kind]}</svg>`)
  const buffer = await paper.screenshot({ type: "jpeg", quality: 85 })
  await paper.context().close()
  return { name, mimeType: "image/jpeg", buffer }
}
/** Draws a signature on the pad with the mouse. */
export async function sign(page) {
  const pad = await page.locator("canvas").first().boundingBox()
  const at = (t) => [pad.x + 60 + t * 230, pad.y + 160 - Math.abs(Math.sin(t * 15)) * 74 * (1.15 - t) + t * 24]
  await page.mouse.move(...at(0))
  await page.mouse.down()
  for (let i = 1; i <= 70; i++) await page.mouse.move(...at(i / 70))
  await page.mouse.up()
}

/** Keeps the notices that are on the screen now in the recording, which leaves them out otherwise. */
export const withNotice = (page) => page.evaluate(() => document.querySelectorAll("[data-rht-toaster]").forEach((el) => el.removeAttribute("data-rht-toaster")))
/** The dark theme sits on the page's root, which a recording does not have, so it goes on the body. */
export const inDark = (page) => page.evaluate(() => document.body.classList.add("dark", "bg-background", "text-foreground"))
/**
 * A printed form (its HTML), as a page the size of the phone. `clip` is the part of the paper to show and
 * `marks` names places on it, `{ signatures: [x, y, width, height] }` in the paper's own pixels, for `css:.signatures`.
 */
export async function paper(page, html, clip, marks = {}) {
  const sheet = await page.context().browser().newPage({ viewport: { width: 1000, height: 1400 }, deviceScaleFactor: 2.4 })
  await sheet.setContent(html)
  await sheet.waitForTimeout(700)
  const picture = (await sheet.screenshot({ type: "jpeg", quality: 90, clip })).toString("base64")
  await sheet.context().close()
  const zoom = 390 / clip.width
  const shown = await page.context().newPage()
  await shown.setContent(
    `<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#fff"><div id="paper" style="width:390px;height:${Math.min(844, clip.height * zoom)}px"></div>${Object.entries(marks)
      .map(([name, [x, y, w, h]]) => `<i class="${name}" style="position:absolute;left:${(x - clip.x) * zoom}px;top:${(y - clip.y) * zoom}px;width:${w * zoom}px;height:${h * zoom}px"></i>`)
      .join("")}</body>`,
  )
  await shown.evaluate((data) => (document.querySelector("#paper").attachShadow({ mode: "open" }).innerHTML = `<img src="data:image/jpeg;base64,${data}" style="width:390px;display:block">`), picture)
  await shown.waitForTimeout(400)
  return shown
}
