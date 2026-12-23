// @vitest-environment node
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import { COPY_SETTINGS, SafeError, requireSettings, safeMessage } from "../../../scripts/lib/backupSettings.mjs"

describe("missing settings", () => {
  const all = Object.fromEntries(COPY_SETTINGS.map((name) => [name, "x".repeat(24)]))

  it("names what is missing and never a value", () => {
    expect(() => requireSettings({ ...all, BACKUP_PASSPHRASE: "", R2_BUCKET: undefined }, COPY_SETTINGS))
      .toThrow("Missing settings: R2_BUCKET, BACKUP_PASSPHRASE. Nothing was read or dumped.")
    expect(() => requireSettings({ ...all, BACKUP_PASSPHRASE: "short" }, COPY_SETTINGS)).toThrow("20 characters")
    expect(() => requireSettings(all, COPY_SETTINGS)).not.toThrow()
  })

  it("stops the command before it reaches the database or Docker", () => {
    const env = { ...process.env, ...all, PROD_DB_URL: "" }
    const result = spawnSync(process.execPath, ["scripts/db-copy.mjs", "run"], { env, encoding: "utf8" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("Missing settings: PROD_DB_URL")
    expect(result.stdout).toBe("")
  })

  it("keeps unexpected error text out of the log", () => {
    expect(safeMessage(Object.assign(new Error("row: Juan"), { code: "23505" }))).not.toContain("Juan")
    expect(safeMessage(new SafeError("Storage upload failed (HTTP 403)."))).toContain("403")
  })
})
