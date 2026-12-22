// @vitest-environment node
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { lockBytes, lockBytesAsync, unlockBytes } from "../../../scripts/lib/backupLock.mjs"
import { hasOpenssl } from "./recoveryHelpers.js"

const PASS = "made-up passphrase for tests"
const folder = mkdtempSync(join(tmpdir(), "backup-lock-test-"))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

describe("locking", () => {
  it("opens with the right password only", () => {
    const locked = lockBytes(Buffer.from("made-up dump"), PASS)
    expect(locked.includes("made-up dump")).toBe(false)
    expect(unlockBytes(locked, PASS).toString()).toBe("made-up dump")
    expect(() => unlockBytes(Buffer.from("not a locked file at all, sorry"), PASS)).toThrow("wrong password or damaged")
  })

  it.skipIf(!hasOpenssl)("works both ways with openssl", () => {
    const env = { ...process.env, P: PASS }
    const args = ["enc", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-pass", "env:P"]
    writeFileSync(join(folder, "ours.enc"), lockBytes(Buffer.from("made-up dump"), PASS))
    expect(execFileSync("openssl", [...args, "-d", "-in", join(folder, "ours.enc")], { env }).toString()).toBe("made-up dump")
    writeFileSync(join(folder, "plain"), "made-up dump")
    const theirs = execFileSync("openssl", [...args, "-salt", "-in", join(folder, "plain")], { env })
    expect(unlockBytes(theirs, PASS).toString()).toBe("made-up dump")
  })
})

describe("locking many files", { timeout: 30000 }, () => {
  it.skipIf(!hasOpenssl)("is the same format as openssl reads", async () => {
    const file = join(folder, "locked")
    writeFileSync(file, await lockBytesAsync(Buffer.from("made-up"), PASS))
    const opened = execFileSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-pass", `pass:${PASS}`, "-in", file], { stdio: ["ignore", "pipe", "pipe"] })
    expect(opened.toString()).toBe("made-up")
  })
})
