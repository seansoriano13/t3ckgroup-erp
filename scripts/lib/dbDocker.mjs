/** Runs docker, keeping its output away from the log: pg_dump and pg_restore messages can quote records. */
import { spawn } from "node:child_process"
import { createReadStream, createWriteStream } from "node:fs"
import { SafeError } from "./backupSettings.mjs"

/** @returns {Promise<{ code: number, stdout: string, stderr: string }>} */
export function docker(args, { env, stdinFile, stdin, stdoutFile } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { env: { ...process.env, ...env } })
    const stdout = []
    const stderr = []
    let written = Promise.resolve()
    if (stdoutFile) {
      const out = createWriteStream(stdoutFile)
      written = new Promise((done, failed) => out.on("finish", done).on("error", failed))
      child.stdout.pipe(out)
    } else {
      child.stdout.on("data", (chunk) => stdout.push(chunk))
    }
    child.stderr.on("data", (chunk) => stderr.push(chunk))
    child.stdin.on("error", () => {}) // the program may stop reading early; its exit code says why
    if (stdinFile) createReadStream(stdinFile).on("error", reject).pipe(child.stdin)
    else child.stdin.end(stdin ?? "")
    child.on("error", () => reject(new SafeError("Docker could not be started.")))
    child.on("close", (code) =>
      written.then(
        () => resolve({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }),
        reject,
      ))
  })
}
