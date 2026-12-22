/**
 * The daily database copy (#1832): dump, prove it restores, lock, upload, read back.
 * The database and Docker work is passed in, so the order and the refusals are testable without them.
 */
import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { completeDailyCopies, copyKeys, manilaMonth, shrunkFrom, stampFor } from "./backupHealth.mjs"
import { lockBytes, sha256, unlockBytes } from "./backupLock.mjs"
import { SafeError } from "./backupSettings.mjs"

/**
 * @param dump         (file) => Promise<{ tables }>   writes the dump; tables are its row counts
 * @param restoreCheck (file, tables) => Promise<{ problems }>
 */
export async function runDbCopy({ store, passphrase, dump, restoreCheck, workDir, now = new Date(), log = () => {} }) {
  const file = join(workDir, "database.dump")
  try {
    const { tables } = await dump(file)
    const plain = readFileSync(file)
    log(`Dump made: ${plain.length} bytes, ${tables.length} tables counted.`)

    const { problems } = await restoreCheck(file, tables)
    if (problems.length) throw new SafeError(`Restore check failed, nothing was uploaded.\n${problems.join("\n")}`)
    log("Restore check passed: row counts match.")

    const stamp = stampFor(now)
    const manifest = { version: 1, stamp, bytes: plain.length, sha256: sha256(plain), tables }
    const lockedDump = lockBytes(plain, passphrase)
    const lockedManifest = lockBytes(Buffer.from(JSON.stringify(manifest)), passphrase)

    const upload = async (folder, name) => {
      const keys = copyKeys(folder, name)
      await store.put(keys.dump, lockedDump)
      if (sha256(unlockBytes(await store.get(keys.dump), passphrase)) !== manifest.sha256) {
        throw new SafeError("The uploaded copy does not open back to the same dump.")
      }
      // Last, so a copy without a manifest is known to be unfinished.
      await store.put(keys.manifest, lockedManifest)
      log(`Uploaded to ${folder}/: ${lockedDump.length} bytes, opens back to the same dump.`)
    }

    await upload("daily", stamp)

    const month = manilaMonth(now)
    const monthly = copyKeys("monthly", month)
    const held = new Set((await store.list(`monthly/${month}.`)).map((o) => o.key))
    if (held.has(monthly.dump) && held.has(monthly.manifest)) log("This month already has its monthly copy.")
    else if (shrunkFrom(completeDailyCopies(await store.list("daily/")))) {
      log("This copy is much smaller, so it is not kept as the month's copy.")
    }
    else await upload("monthly", month)
  } finally {
    rmSync(file, { force: true })
  }
}

/** Downloads and opens one copy (`latest`, a daily stamp or `monthly/YYYY-MM`) into a folder, checked against its manifest. */
export async function openCopy({ store, passphrase, which, folder }) {
  const month = /^monthly\/(\d{4}-\d\d)$/.exec(which)?.[1]
  const name = month ?? (which === "latest" ? completeDailyCopies(await store.list("daily/")).at(-1)?.stamp : which)
  if (!name) throw new SafeError("There is no complete daily copy in storage.")
  const keys = copyKeys(month ? "monthly" : "daily", name)
  const manifestBytes = unlockBytes(await store.get(keys.manifest), passphrase)
  let manifest
  try {
    manifest = JSON.parse(manifestBytes)
  } catch {
    throw new SafeError("Could not open the copy: wrong password or damaged file.")
  }
  const plain = unlockBytes(await store.get(keys.dump), passphrase)
  if (sha256(plain) !== manifest.sha256) throw new SafeError("The opened dump does not match its manifest.")
  mkdirSync(folder, { recursive: true })
  const dumpFile = join(folder, `${name}.dump`)
  writeFileSync(dumpFile, plain)
  writeFileSync(join(folder, `${name}.manifest.json`), manifestBytes)
  return { dumpFile, manifest }
}
