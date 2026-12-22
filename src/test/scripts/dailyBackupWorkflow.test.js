// @vitest-environment node
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const workflow = readFileSync(".github/workflows/daily-backup.yml", "utf8").replace(/\r\n/g, "\n")
const crons = [...workflow.matchAll(/- cron: "([^"]+)"/g)].map((match) => match[1])
const [night, noon] = crons
const steps = workflow.split(/\n      - /).slice(1)
const step = (name) => steps.find((text) => text.startsWith(`name: ${name}\n`))
const at = (name) => steps.indexOf(step(name))

describe("the daily recovery copy workflow", () => {
  it("decides in one place which runs copy, from the night run's own time", () => {
    expect(crons).toHaveLength(2)
    expect(workflow.split(noon)).toHaveLength(2) // the noon time is written once, so changing it cannot make noon copy
    expect(workflow).toContain(`FULL_COPY: \${{ github.event_name == 'workflow_dispatch' || github.event.schedule == '${night}' }}`)
    for (const name of ["Require the database copy's settings", "Report a missing files key early", "Copy the database", "Copy the uploaded files"]) {
      expect(step(name)).toMatch(/\n        if: .*env\.FULL_COPY == 'true'/)
    }
    expect(step("Check what is in storage")).not.toContain("FULL_COPY")
  })

  it("reports a missing files key before the database copy, without stopping it", () => {
    const report = step("Report a missing files key early")
    expect(report).toContain("::error::PROD_SUPABASE_SERVICE_ROLE_KEY is missing")
    expect(report).not.toMatch(/exit [1-9]/)
    expect(at("Report a missing files key early")).toBeLessThan(at("Copy the database"))
  })
})
