// Takes one run for scripts/access-check.mjs: every active person's rights and,
// off prod, what they can do in every table that has access rules (#1833).
// The method is explained in the header of access-check.mjs.
import pg from "pg"
import { RIGHTS, callOnce, policyExpression, targetRefusal } from "./accessCheck.mjs"
import { rightsOfOldRow } from "./accessGroups.mjs"
import { literal } from "./dbQuery.mjs"

/** Rows offered to each table's insert rule. Picked by primary key, so two runs pick alike. */
const SAMPLE = 25
/** Tables asked about in one message. */
const CHUNK = 40

const quote = (name) => `"${name.replace(/"/g, '""')}"`

function connect(url) {
  const local = /^(127\.0\.0\.1|localhost)$/.test(new URL(url).hostname)
  return new pg.Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } })
}

async function readPeople(client) {
  const engine = (await client.query("select to_regclass('public._access_held') is not null as yes")).rows[0].yes
  const held = engine
    ? `(select jsonb_object_agg(x.right_key, x.level) from (
          select h.right_key, case when bool_or(h.level = 'full') then 'full' else 'view' end as level
            from public._access_held h where h.employee_id = e.id group by h.right_key) x)`
    : "null::jsonb"
  const extra = engine ? (await client.query("select key from public.access_rights")).rows.map((r) => r.key) : []
  const { rows } = await client.query(
    `select e.id, coalesce(e.name, e.email, e.id::text) as name, e.email, to_jsonb(e) as row, ${held} as held,
            (select u.id from auth.users u where lower(u.email) = lower(e.email) limit 1) as sub
       from public.employees e where e.is_deleted is not true order by e.id`,
  )
  const keys = [...new Set([...Object.keys(RIGHTS), ...extra])]
  const people = rows.map((r) => {
    // A database without the engine yet (prod before 1.101.0) answers from the old switches.
    const held = engine ? r.held : Object.fromEntries(rightsOfOldRow(r.row).map((key) => [key, "full"]))
    return {
      id: r.id,
      name: r.name,
      email: r.email,
      sub: r.sub ?? r.id,
      rights: Object.fromEntries(keys.map((key) => [key, held?.[key] ?? "none"])),
    }
  })
  return { engine, people }
}

/** Helpers safe to work out once per query, as pg_get_expr spells them. */
async function readHelpers(client) {
  const { rows } = await client.query(`
    select case when pg_function_is_visible(p.oid) then quote_ident(p.proname)
                else quote_ident(n.nspname) || '.' || quote_ident(p.proname) end as name
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.pronargs = 0 and p.provolatile <> 'v' and not p.proretset and p.prokind = 'f'`)
  return new Set(rows.map((r) => r.name))
}

async function readTables(client) {
  const helpers = await readHelpers(client)
  const { rows } = await client.query(`
    select c.oid, n.nspname as schema, c.relname as name,
           has_any_column_privilege('authenticated', c.oid, 'SELECT') as can_select,
           has_any_column_privilege('authenticated', c.oid, 'INSERT') as can_insert,
           has_any_column_privilege('authenticated', c.oid, 'UPDATE') as can_update,
           has_table_privilege('authenticated', c.oid, 'DELETE') as can_delete,
           (select string_agg(quote_ident(a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
              from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
             where i.indrelid = c.oid and i.indisprimary) as pk,
           coalesce((select jsonb_agg(jsonb_build_object(
                'cmd', p.polcmd, 'permissive', p.polpermissive,
                'using', pg_get_expr(p.polqual, p.polrelid), 'check', pg_get_expr(p.polwithcheck, p.polrelid))
                order by p.polname)
              from pg_policy p
             where p.polrelid = c.oid
               and exists (select 1 from unnest(p.polroles) role
                            where case when role = 0 then true else pg_has_role('authenticated', role, 'member') end)
           ), '[]') as policies,
           coalesce((select jsonb_object_agg(a.attname, f.confrelid::regclass::text = 'auth.users')
              from pg_constraint f join pg_attribute a on a.attrelid = f.conrelid and a.attnum = f.conkey[1]
             where f.conrelid = c.oid and f.contype = 'f' and cardinality(f.conkey) = 1
               and f.confrelid in (to_regclass('public.employees'), to_regclass('auth.users'))
           ), '{}') as person_columns
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'storage') and c.relkind in ('r', 'p') and c.relrowsecurity
       and not c.relispartition
     order by 1 + (n.nspname <> 'public')::int, c.relname`)
  return rows.map((t, i) => ({
    ...t,
    key: `${t.schema}.${t.name}`,
    from: `${quote(t.schema)}.${quote(t.name)}`,
    setting: `accesscheck.t${i}`,
    rules: rulesOf(t.policies, helpers),
  }))
}

/** The three rules of a table, ready to put in a query. "false" lets nothing through. */
function rulesOf(policies, helpers) {
  const rule = (command, part) => callOnce(policyExpression(policies, command, part), helpers)
  const [using, check] = [rule("update", "using"), rule("update", "check")]
  return {
    insert: rule("insert", "check"),
    // Mostly the same text, which need not run twice.
    update: using === check ? using : `${using} and ${check}`,
    delete: rule("delete", "using"),
  }
}

/** Row counts, and the sample rows kept on the server for the insert rules. */
async function loadSamples(client, tables) {
  for (const t of tables) {
    const { rows } = await client.query(
      `select count(*)::int as total,
              set_config('${t.setting}', coalesce((select jsonb_agg(to_jsonb(s)) from
                (select * from ${t.from} order by ${t.pk ?? "ctid"} limit ${SAMPLE}) s), '[]')::text, true)
         from ${t.from}`,
    )
    t.total = rows[0].total
  }
}

/** The select-list items that answer one table for one person, and how to read them. */
function questions(t, person, i) {
  const parts = []
  const result = { read: 0, insert: false, update: 0, delete: 0 }
  if (!t.can_select) result.read = "not allowed"
  if (!t.can_insert) result.insert = false
  const count = (op) => (t[`can_${op}`] && t.rules[op] !== "false" ? `count(*) filter (where ${t.rules[op]})` : "0")

  if (t.can_select && t.total > 0) {
    parts.push(`(select json_build_array(count(*), ${count("update")}, ${count("delete")}) from ${t.from}) as r${i}`)
  }

  if (t.can_insert && t.rules.insert !== "false") {
    // Each sample row as it is, the same row as this person's own, and a blank one of theirs.
    const mine = literal(
      JSON.stringify(Object.fromEntries(Object.entries(t.person_columns).map(([c, auth]) => [c, auth ? person.sub : person.id]))),
    )
    parts.push(`(select exists(select 1 from jsonb_populate_recordset(null::${t.from}, (
        select coalesce(jsonb_agg(x), '[]') from (
          select v as x from jsonb_array_elements(current_setting('${t.setting}')::jsonb) v
          union all select v || ${mine}::jsonb from jsonb_array_elements(current_setting('${t.setting}')::jsonb) v
          union all select ${mine}::jsonb) candidates
      )) as ${quote(t.name)} where ${t.rules.insert})) as i${i}`)
  }

  return {
    parts,
    read(row) {
      const counts = row?.[`r${i}`]
      if (counts) Object.assign(result, { read: counts[0], update: counts[1], delete: counts[2] })
      if (row && `i${i}` in row) result.insert = row[`i${i}`]
      return result
    },
  }
}

/** Runs `select <parts>` as the person, then drops back. Nothing stays set. */
async function askAs(client, person, parts) {
  const claims = JSON.stringify({ sub: person.sub, email: person.email, role: "authenticated", aud: "authenticated" })
  try {
    const reply = await client.query(
      `savepoint ask;
       select set_config('request.jwt.claims', ${literal(claims)}, true);
       set local role authenticated;
       select ${parts.join(",\n")};
       rollback to savepoint ask; release savepoint ask`,
    )
    return reply[3].rows[0]
  } catch (error) {
    await client.query("rollback to savepoint ask; release savepoint ask")
    throw error
  }
}

async function checkPerson(client, person, tables, broken) {
  const asked = tables.map((t, i) => ({ t, q: questions(t, person, i) }))
  const answers = {}
  const alone = async ({ t, q }) => {
    try {
      answers[t.key] = q.read(q.parts.length ? await askAs(client, person, q.parts) : null)
    } catch (error) {
      broken.add(t.key)
      const failed = `error ${error.code ?? error.message}`
      answers[t.key] = { read: failed, insert: failed, update: failed, delete: failed }
    }
  }

  const together = asked.filter(({ t }) => !broken.has(t.key))
  for (let start = 0; start < together.length; start += CHUNK) {
    const chunk = together.slice(start, start + CHUNK)
    const parts = chunk.flatMap(({ q }) => q.parts)
    try {
      const row = parts.length ? await askAs(client, person, parts) : null
      for (const { t, q } of chunk) answers[t.key] = q.read(row)
    } catch {
      // One bad rule fails the whole message: ask table by table to find it.
      for (const one of chunk) await alone(one)
    }
  }
  for (const one of asked) if (!(one.t.key in answers)) await alone(one)
  return Object.fromEntries(tables.map((t) => [t.key, answers[t.key]]))
}

/**
 * One run. Every connection works inside a single READ ONLY transaction that is
 * rolled back. `rightsOnly` is forced on prod.
 */
export async function takeRun({ target, url, prodUrl, connections = 4, rightsOnly = false, onProgress }) {
  const refused = targetRefusal({ target, url, prodUrl })
  if (refused) throw new Error(refused)
  const wantTables = target !== "prod" && !rightsOnly
  const started = Date.now()
  const clients = []
  const open = async () => {
    const client = connect(url)
    await client.connect()
    clients.push(client)
    await client.query(
      "begin transaction isolation level repeatable read, read only; set local statement_timeout = '300s'; set local jit = off",
    )
    return client
  }

  try {
    const first = await open()
    const { engine, people } = await readPeople(first)
    const run = { target, takenAt: new Date().toISOString(), engine, tables: null, people }

    if (wantTables) {
      const bypass = await first.query("select rolbypassrls or rolsuper as yes from pg_roles where rolname = current_user")
      if (!bypass.rows[0].yes) throw new Error("This database user cannot see past access rules, so the counts would be wrong.")
      const tables = await readTables(first)
      // The same data for every connection.
      const snapshot = (await first.query("select pg_export_snapshot() as id")).rows[0].id
      const workers = [first]
      const extra = Math.max(1, Math.min(connections, target === "local" ? 8 : 4, people.length || 1)) - 1
      for (let i = 0; i < extra; i++) {
        const client = connect(url)
        await client.connect()
        clients.push(client)
        await client.query(
          `begin transaction isolation level repeatable read, read only; set transaction snapshot ${literal(snapshot)};
           set local statement_timeout = '300s'; set local jit = off`,
        )
        workers.push(client)
      }
      await Promise.all(workers.map((client) => loadSamples(client, tables)))
      run.tables = Object.fromEntries(tables.map((t) => [t.key, t.total]))

      const queue = [...people]
      const broken = new Set()
      let done = 0
      await Promise.all(
        workers.map(async (client) => {
          for (let person = queue.shift(); person; person = queue.shift()) {
            person.tables = await checkPerson(client, person, tables, broken)
            onProgress?.(++done, people.length)
          }
        }),
      )
    }

    for (const person of people) {
      delete person.email
      delete person.sub
    }
    run.seconds = Math.round((Date.now() - started) / 100) / 10
    return run
  } finally {
    await Promise.all(
      clients.map((c) =>
        c
          .query("rollback")
          .catch(() => {})
          .then(() => c.end())
          .catch(() => {}),
      ),
    )
  }
}
