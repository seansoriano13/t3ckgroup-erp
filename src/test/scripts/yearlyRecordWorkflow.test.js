// @vitest-environment node
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

// #1848: the PDF job runs in a public repository, against production.

const workflow = readFileSync(".github/workflows/yearly-record-pdfs.yml", "utf8").replace(/\r\n/g, "\n")
const steps = workflow.split(/\n {6}- /).slice(1)
const at = (text) => steps.findIndex((step) => step.includes(text))

/** The command as a runner or a person starts it, with only the settings given. */
const command = (args, env = {}) =>
  spawnSync(process.execPath, ["scripts/yearly-record/run.mjs", ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" })

describe("the yearly record PDFs workflow", () => {
  it("runs hourly and by hand, one job at a time, and may only read the repository", () => {
    expect(workflow).toMatch(/- cron: "[1-5]?\d \* \* \* \*"/)
    expect(workflow).toContain("workflow_dispatch:")
    expect(workflow).toContain("group: yearly-record-pdfs")
    expect(workflow).toContain("permissions:\n  contents: read\n")
  })

  it("installs nothing when no record waits", () => {
    const check = at("run.mjs check")
    for (const work of ["pnpm/action-setup", "pnpm install", "playwright install", "run.mjs run"]) {
      expect(at(work)).toBeGreaterThan(check)
      expect(steps[at(work)]).toContain("steps.check.outputs.waiting == 'true'")
    }
  })

  it("keeps nothing and publishes nothing", () => {
    for (const leak of ["upload-artifact", "actions/cache", "cache: ", "GITHUB_STEP_SUMMARY", "set -x"]) {
      expect(workflow).not.toContain(leak)
    }
  })
})

describe("the job's command line", () => {
  it.each([["check"], ["run"], ["give-up"]])("%s refuses to guess which project it is for", (name) => {
    const result = command([name], { SUPABASE_URL: "https://abc.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", VITE_SUPABASE_URL: "x" })

    expect(result.status).toBe(1)
    expect(result.stdout).toContain("Missing settings: YEARLY_RECORD_SUPABASE_URL, YEARLY_RECORD_SERVICE_ROLE_KEY.")
  })

  it("takes only a project's address, and never repeats what it was given", () => {
    const result = command(["check"], { YEARLY_RECORD_SUPABASE_URL: "https://secret.example", YEARLY_RECORD_SERVICE_ROLE_KEY: "k" })

    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain("secret.example")
  })

  it("says nothing of an unreachable project but the kind of error", () => {
    const result = command(["check"], { YEARLY_RECORD_SUPABASE_URL: "http://127.0.0.1:9", YEARLY_RECORD_SERVICE_ROLE_KEY: "k" })

    expect(result.status).toBe(1)
    expect(result.stdout.trim()).toMatch(/^Unexpected TypeError.*withheld from the public log\.$/)
    expect(result.stderr).toBe("")
  })
})
