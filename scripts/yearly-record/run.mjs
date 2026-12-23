/**
 * The yearly record's PDF job (#1848). Run by .github/workflows/yearly-record-pdfs.yml, or by hand
 * (docs/runbooks/yearly-record-pdfs.md):
 *
 *   node scripts/yearly-record/run.mjs check     is any record waiting? Needs no installed packages.
 *   node scripts/yearly-record/run.mjs run       make the PDFs of every record that waits
 *   node scripts/yearly-record/run.mjs give-up   fail every record that waits (the job could not be set up)
 *
 * The project comes only from YEARLY_RECORD_SUPABASE_URL and YEARLY_RECORD_SERVICE_ROLE_KEY: no env file is
 * read and nothing is assumed, so it never works on a project nobody named. The log is public: totals only.
 */
import { appendFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { SafeError, requireSettings, safeMessage } from "../lib/backupSettings.mjs"

export const SETTINGS = ["YEARLY_RECORD_SUPABASE_URL", "YEARLY_RECORD_SERVICE_ROLE_KEY"]

function project(env) {
  requireSettings(env, SETTINGS)
  const url = env.YEARLY_RECORD_SUPABASE_URL.trim().replace(/\/+$/, "")
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$|^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) {
    throw new SafeError("YEARLY_RECORD_SUPABASE_URL is not a project's address.")
  }
  return { url, key: env.YEARLY_RECORD_SERVICE_ROLE_KEY.trim() }
}

/** A database function over plain fetch, for the two commands that run before anything is installed. */
async function call({ url, key }, fn, args = {}) {
  const response = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  })
  if (!response.ok) throw new SafeError(`The database answered ${response.status} to ${fn}.`)
  const text = await response.text()
  return text ? JSON.parse(text) : null
}

/**
 * Ends on its own once the last connection closes: exiting at once trips an assertion in Node on Windows.
 * A handle that lingers is cut after a few seconds.
 */
function finish(code) {
  process.exitCode = code
  setTimeout(() => process.exit(code), 5000).unref()
}

const commands = {
  async check(to, env) {
    const waiting = (await call(to, "yearly_record_pdf_waiting")) > 0
    console.log(waiting ? "A record is waiting for its PDFs." : "Nothing is waiting.")
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `waiting=${waiting}\n`)
  },

  async run(to) {
    const { createClient } = await import("@supabase/supabase-js")
    const { runPdfJobs } = await import("./job.mjs")
    const { createEngine } = await import("./engine.mjs")
    const db = createClient(to.url, to.key, { auth: { autoRefreshToken: false, persistSession: false } })
    const totals = await runPdfJobs({
      db,
      createEngine: () => createEngine({ supabaseUrl: to.url, serviceKey: to.key }),
      log: (line) => console.log(line),
    })
    return totals.failedRuns ? 1 : 0
  },

  async "give-up"(to) {
    const job = randomUUID()
    let given = 0
    for (;;) {
      const [run] = (await call(to, "yearly_record_pdf_claim", { p_job: job })) ?? []
      if (!run) break
      await call(to, "yearly_record_fail", { p_run_id: run.run_id, p_file_id: null, p_error: "The PDF job could not be set up." })
      given += 1
    }
    console.log(`Records marked as failed: ${given}.`)
  },
}

try {
  // Either could print what the browser or a request holds.
  delete process.env.DEBUG
  delete process.env.PWDEBUG
  const command = commands[process.argv[2]]
  if (!command) throw new SafeError("Say which: check, run or give-up.")
  const fail = (error) => {
    console.log(safeMessage(error))
    process.exit(1)
  }
  process.on("uncaughtException", fail)
  process.on("unhandledRejection", fail)
  finish((await command(project(process.env), process.env)) ?? 0)
} catch (error) {
  console.log(safeMessage(error))
  finish(1)
}
