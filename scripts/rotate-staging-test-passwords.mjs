#!/usr/bin/env node
/**
 * Sets a new password on every staging test login, and changes nothing else:
 *
 *   <login>@staging   the mock employees (seed-mock-employees.mjs)  ← MOCK_STAGING_PASSWORD
 *   <name>@demo       the Purchasing demo cast (demo-purchasing-setup.mjs)  ← DEMO_STAGING_PASSWORD
 *
 * Both passwords come from .env.local, never from the repo: the repo is public, and staging holds
 * copies of real records. Real people's logins are not touched, and neither are removed employees'
 * (theirs stay random, so they stay switched off).
 *
 * Staging only. Without --apply it rolls back and prints the counts, so the default run is a rehearsal.
 *
 *   node scripts/rotate-staging-test-passwords.mjs            # dry run
 *   node scripts/rotate-staging-test-passwords.mjs --apply
 */
import pg from "pg"
import { fileURLToPath } from "url"
import { dirname, join } from "path"
import { loadDotEnvLocal, stagingPassword } from "./lib/seedShared.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const PROD_PROJECT_REF = "epqmberwewztzbrkhhss"

const ROTATE = `
  update auth.users u
     set encrypted_password = crypt($2, gen_salt('bf')), updated_at = now()
   where lower(u.email) like $1
     and exists (
       select 1 from public.employees e
        where lower(e.email) = lower(u.email) and e.is_deleted is not true
     )`

async function main() {
  const apply = process.argv.includes("--apply")
  const env = loadDotEnvLocal(repoRoot)
  const url = env.STAGING_DB_URL ?? process.env.STAGING_DB_URL
  if (!url) throw new Error("STAGING_DB_URL is not set (.env.local or the environment).")
  if (url.includes(PROD_PROJECT_REF)) throw new Error("STAGING_DB_URL points at the production project. This script only writes to staging.")
  const passwords = [
    ["%@staging", stagingPassword(env, "MOCK_STAGING_PASSWORD")],
    ["%@demo", stagingPassword(env, "DEMO_STAGING_PASSWORD")],
  ]

  const c = new pg.Client({ connectionString: url })
  await c.connect()
  console.log(apply ? "APPLYING to STAGING" : "DRY RUN on STAGING (rolls back; pass --apply to commit)")
  try {
    await c.query("begin")
    for (const [pattern, password] of passwords) {
      const { rowCount } = await c.query(ROTATE, [pattern, password])
      console.log(`  ${pattern.slice(1)}: ${rowCount} login(s) get the new password`)
    }
    await c.query(apply ? "commit" : "rollback")
    console.log(apply ? "Done." : "Rolled back. Run again with --apply.")
  } catch (error) {
    await c.query("rollback").catch(() => {})
    throw error
  } finally {
    await c.end()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
