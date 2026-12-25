/**
 * The browser behind the PDF job (#1848). The app's own print modules run in a Vite harness page, so a PDF is
 * the document the app's Print button makes; Chromium then writes it to a file as its "Save as PDF" would.
 *
 * The service-role key stays in this Node process: the page is given a placeholder, and the key is put on each
 * request as it leaves. Only known reads leave at all (requests.mjs). Nothing the browser says is printed,
 * because the log is public.
 */
import { fileURLToPath } from "node:url"
import path from "node:path"
import { kindOfRequest } from "./requests.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const HARNESS = "/scripts/yearly-record/harness.html"
const BUILD_MS = 120_000

/** The company's time and the app's number formats, whatever the machine is set to. */
const CONTEXT = { locale: "en-US", timezoneId: "Asia/Manila", serviceWorkers: "block" }

const within = (ms, work) => {
  let timer
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("Took too long.")), ms)))
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

async function quietly(work) {
  const { log, info, warn, error } = console
  console.log = console.info = console.warn = console.error = () => {}
  try {
    return await work()
  } finally {
    Object.assign(console, { log, info, warn, error })
  }
}

/** Every font the document asks for, and every picture on it, or an error: never a quietly incomplete PDF. */
async function everythingLoaded() {
  const links = [...document.querySelectorAll('link[rel="stylesheet"]')]
  if (links.some((link) => !link.sheet)) throw new Error("A stylesheet did not load.")
  const families = links.flatMap((link) => new URL(link.href).searchParams.getAll("family").map((f) => f.split(":")[0]))
  for (const family of families) {
    if (!(await document.fonts.load(`12px "${family}"`)).length) throw new Error("A font did not load.")
  }
  document.body.getBoundingClientRect()
  await document.fonts.ready
  if ([...document.fonts].some((face) => face.status === "error")) throw new Error("A font did not load.")
  for (const image of document.images) {
    await image.decode()
    if (!image.naturalWidth) throw new Error("A picture did not load.")
  }
  // Two frames, so a script that fits text once the fonts are in has run.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
}

/**
 * `send(route, headers)` answers a data request with the key on it; a test passes its own to stand in for
 * what the local database does not have.
 */
export async function createEngine({ supabaseUrl, serviceKey, send }) {
  const { createServer } = await import("vite")
  const { chromium } = await import("@playwright/test")
  // Given to the app in place of what an env file holds. The key is not among them.
  process.env.VITE_SUPABASE_URL = supabaseUrl
  process.env.VITE_SUPABASE_ANON_KEY = "the-job-adds-the-key"
  process.env.VITE_APP_ENV = "local"

  let server
  let browser
  const close = async () => {
    await browser?.close().catch(() => {})
    await server?.close().catch(() => {})
  }
  try {
    // The router plugin writes to the console whatever the log level.
    server = await quietly(async () => {
      const started = await createServer({
        root: ROOT,
        configFile: path.join(ROOT, "vite.config.js"),
        logLevel: "silent",
        // Its own cache: one shared with a running dev server can be rewritten under the page.
        cacheDir: path.join(ROOT, "node_modules/.vite-yearly-record"),
        server: { host: "127.0.0.1", port: 5199, hmr: false, watch: null },
        optimizeDeps: { entries: [HARNESS.slice(1)] },
      })
      return started.listen()
    })
    // Not "localhost": the leave form's QR code would then point at a developer's machine.
    const harnessOrigin = `http://127.0.0.1:${server.httpServer.address().port}`
    browser = await chromium.launch()

    let refused = 0
    const answer =
      send ??
      (async (route, headers) => route.fulfill({ response: await route.fetch({ headers }) }).then(() => undefined))
    const data = await browser.newContext(CONTEXT)
    await data.route("**/*", async (route) => {
      const request = route.request()
      const kind = kindOfRequest({ method: request.method(), url: request.url() }, { supabaseUrl, harnessOrigin })
      try {
        if (kind === "app" || kind === "font") return await route.continue()
        if (kind !== "data") {
          if (new URL(request.url()).origin === new URL(supabaseUrl).origin) refused += 1
          return await route.abort()
        }
        const headers = {
          ...request.headers(),
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          // The new secret keys are refused for a browser's user agent.
          "user-agent": "yearly-record-job",
        }
        await answer(route, headers)
      } catch {
        refused += 1
        await route.abort().catch(() => {})
      }
    })
    // A read the database refuses must fail the record: the app would print the form without it.
    data.on("response", (response) => {
      if (response.status() >= 400 && response.url().startsWith(new URL(supabaseUrl).origin)) refused += 1
    })
    data.on("requestfailed", (request) => {
      if (request.url().startsWith(new URL(supabaseUrl).origin)) refused += 1
    })

    const paper = await browser.newContext(CONTEXT)
    await paper.route("**/*", (route) => {
      const kind = kindOfRequest({ method: route.request().method(), url: route.request().url() }, { supabaseUrl, harnessOrigin })
      return kind === "font" ? route.continue() : route.abort()
    })

    let harness
    const openHarness = async () => {
      await harness?.close().catch(() => {})
      harness = await data.newPage()
      harness.setDefaultTimeout(BUILD_MS)
      await harness.goto(`${harnessOrigin}${HARNESS}`)
      await harness.waitForFunction(() => Boolean(window.yearlyRecord))
    }
    await openHarness()

    const pdfOf = async (html) => {
      const sheet = await paper.newPage()
      try {
        await sheet.setContent(html, { waitUntil: "load", timeout: BUILD_MS })
        await within(BUILD_MS, sheet.evaluate(everythingLoaded))
        return await sheet.pdf({ preferCSSPageSize: true, printBackground: true })
      } finally {
        await sheet.close().catch(() => {})
      }
    }

    return {
      close,
      /** One record's PDF. An error marked `fatal` means no further record can be made. */
      async render(form, record) {
        try {
          refused = 0
          const html = await within(BUILD_MS, harness.evaluate(([f, r]) => window.yearlyRecord.build(f, r), [form, record]))
          if (refused) throw new Error("A read was refused or did not arrive.")
          return await pdfOf(html)
        } catch (error) {
          if (!browser.isConnected()) throw Object.assign(new Error("The browser stopped."), { fatal: true })
          // A page that hung or crashed is replaced; if that fails too, nothing more can be made.
          if (harness.isClosed() || error.message === "Took too long.") {
            await openHarness().catch(() => {
              throw Object.assign(new Error("The app's page did not reopen."), { fatal: true })
            })
          }
          throw error
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
