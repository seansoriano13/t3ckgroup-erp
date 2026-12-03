// The edge function type gate: functions known to fail may only go down.
//
//   node scripts/edge-typecheck.mjs            fail if a function not in the baseline fails,
//                                              or a baselined function now passes
//   node scripts/edge-typecheck.mjs --update   rewrite the baseline to today's failing list
//
// Needs Deno on the PATH. The baseline is scripts/edge-typecheck-baseline.json,
// an array of function names. The functions are written loosely typed, so the check runs
// non-strict (scripts/edge-typecheck.deno.json, read by nothing else): it is there to catch
// wrong names, wrong arguments and broken imports.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const functionsDir = fileURLToPath(new URL('../supabase/functions/', import.meta.url))
const configPath = fileURLToPath(new URL('./edge-typecheck.deno.json', import.meta.url))
const baselinePath = fileURLToPath(new URL('./edge-typecheck-baseline.json', import.meta.url))

const names = readdirSync(functionsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== '_shared')
  .map((d) => d.name)
  .filter((n) => existsSync(`${functionsDir}${n}/index.ts`))
  .sort()

const failing = []
const firstError = {}
for (const name of names) {
  const run = spawnSync('deno', ['check', '--config', configPath, `${functionsDir}${name}/index.ts`], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
  if (run.error) {
    console.error(`Could not run deno: ${run.error.message}`)
    process.exit(2)
  }
  if (run.status !== 0) {
    failing.push(name)
    firstError[name] = (run.stderr || run.stdout || '').trim().split('\n').slice(0, 12).join('\n')
  }
}

if (process.argv.includes('--update')) {
  writeFileSync(baselinePath, JSON.stringify(failing, null, 2) + '\n')
  console.log(`edge-typecheck: baseline written, ${failing.length} failing of ${names.length}`)
  process.exit(0)
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
const newlyFailing = failing.filter((n) => !baseline.includes(n))
const nowPassing = baseline.filter((n) => !failing.includes(n))

for (const n of newlyFailing) console.error(`FAIL ${n}\n${firstError[n]}\n`)
for (const n of nowPassing) console.error(`remove ${n} from the baseline`)

console.log(
  `edge-typecheck: ${names.length} functions, ${failing.length} failing, ${baseline.length} baselined`,
)
process.exit(newlyFailing.length || nowPassing.length ? 1 : 0)
