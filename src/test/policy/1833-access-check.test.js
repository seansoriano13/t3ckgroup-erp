/**
 * #1833: the access check, run against the local database.
 *
 * The run works out insert, update and delete from the catalogue inside a read
 * only transaction, so the first thing proved here is that its answers match
 * real writes (made with triggers off and rolled back). Then a made-up change
 * of access has to be caught.
 */
import pg from "pg"
import { it, expect, beforeAll } from "vitest"
import { DB_URL, serviceClient, sql } from "./support/stack.js"
import { CAST, ensureCastLoaded } from "./support/cast.js"
import { compareRuns, mismatches, RIGHTS } from "../../../scripts/lib/accessCheck.mjs"
import { takeRun } from "../../../scripts/lib/accessRun.mjs"

const PEOPLE = ["ordinary", "finance", "hr", "superAdmin"]

let ids
let before
const of = (run, key) => run.people.find((p) => p.id === ids[key])
const take = () => takeRun({ target: "local", url: DB_URL })

beforeAll(async () => {
  ids = await ensureCastLoaded()
  before = await take()
})

it("covers every active person, every right and every table with access rules", async () => {
  const { rows: active } = await sql().query("select id from public.employees where is_deleted is not true")
  const { rows: tables } = await sql().query(
    `select n.nspname || '.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'storage') and c.relkind in ('r', 'p') and c.relrowsecurity and not c.relispartition`,
  )
  expect(before.people.map((p) => p.id).sort()).toEqual(active.map((r) => r.id).sort())
  expect(of(before, "deleted")).toBeUndefined()
  expect(Object.keys(before.tables).sort()).toEqual(tables.map((r) => r.name).sort())
  for (const person of before.people) {
    expect(Object.keys(person.rights)).toEqual(expect.arrayContaining(Object.keys(RIGHTS)))
    expect(Object.keys(person.tables)).toHaveLength(tables.length)
  }
  const failed = before.people.flatMap((p) =>
    Object.entries(p.tables)
      .filter(([, t]) => String(t.read).startsWith("error"))
      .map(([table, t]) => `${table} ${t.read}`),
  )
  expect([...new Set(failed)]).toEqual([])
  expect(mismatches(before)).toEqual([])
  expect(of(before, "finance").rights.finance).toEqual({ switch: true, engine: "full" })
})

it("says about update and delete what a real write does", async () => {
  // Triggers off needs the superuser; everything here is rolled back.
  const admin = new pg.Client({ connectionString: DB_URL.replace("postgres:postgres@", "supabase_admin:postgres@") })
  await admin.connect()
  const { rows: columns } = await admin.query(
    `select distinct on (c.oid) n.nspname || '.' || c.relname as key, quote_ident(n.nspname) || '.' || quote_ident(c.relname) as "from",
            quote_ident(a.attname) as col
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where a.attgenerated = '' and a.attidentity <> 'a'
        and has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE')
      order by c.oid, a.attnum`,
  )
  const wrong = []
  let compared = 0
  try {
    for (const key of PEOPLE) {
      const { rows: who } = await sql().query("select id, email from public.employees where id = $1", [ids[key]])
      const { rows: user } = await sql().query("select id from auth.users where email = $1", [who[0].email])
      const claims = JSON.stringify({ sub: user[0].id, email: who[0].email, role: "authenticated" })
      const affected = async (statement) => {
        await admin.query("begin; set local session_replication_role = replica")
        try {
          await admin.query("select set_config('request.jwt.claims', $1, true)", [claims])
          await admin.query("set local role authenticated")
          return (await admin.query(statement)).rowCount
        } catch (error) {
          return error.code
        } finally {
          await admin.query("rollback")
        }
      }
      for (const { key: table, from, col } of columns) {
        const answer = of(before, key).tables[table]
        if (!answer || !before.tables[table] || typeof answer.read !== "number") continue
        for (const [op, statement] of [
          ["update", `update ${from} set ${col} = ${col} where ${col} is not distinct from ${col}`],
          ["delete", `delete from ${from} where ctid is not null`],
        ]) {
          const real = await affected(statement)
          if (typeof real !== "number") continue // refused whole, or not comparable
          compared++
          if (real !== answer[op]) wrong.push(`${key} ${table} ${op}: run says ${answer[op]}, a real one did ${real}`)
        }
      }
    }
  } finally {
    await admin.end()
  }
  expect(wrong).toEqual([])
  expect(compared).toBeGreaterThan(50)
})

it("says about insert what a real insert does", () => {
  // Rules the tier proves elsewhere: HR and Super Admins add employees, and only they.
  expect(of(before, "hr").tables["public.employees"].insert).toBe(true)
  expect(of(before, "ordinary").tables["public.employees"].insert).toBe(false)
  // Nobody signed in writes the engine's tables directly.
  expect(of(before, "superAdmin").tables["public.access_group_members"].insert).toBe(false)
  // Filing your own leave: passes only for a row made the person's own.
  expect(of(before, "ordinary").tables["public.sil_leaves"].insert).toBe(true)
})

it("catches a made-up difference and names it", async () => {
  const service = serviceClient()
  const finance = () => service.from("employees").update({ has_finance_flow: false }).eq("id", ids.finance)
  let after
  try {
    expect((await finance()).error).toBeNull()
    await sql().query("create policy zz_access_check on public.access_log for select to authenticated using (true)")
    await sql().query(
      "insert into public.access_log (employee_id, group_id, action) values ($1, gen_random_uuid(), 'added')",
      [ids.ordinary],
    )
    after = await take()
  } finally {
    await sql().query("drop policy if exists zz_access_check on public.access_log")
    await service.from("employees").update({ has_finance_flow: true }).eq("id", ids.finance)
  }
  const texts = compareRuns(before, after).differences.map((d) => d.text)
  expect(texts).toContain(`${CAST.finance.name}, Finance: was Full access, now no access.`)
  expect(texts.filter((t) => t.startsWith(`${CAST.ordinary.name}, public.access_log, rows they can read: was 0, now`))).toHaveLength(1)
})

it("writes nothing, even when an access rule tries to", async () => {
  await sql().query(`
    create table public.zz_trace (n int);
    create table public.zz_probe (n int);
    insert into public.zz_probe values (1);
    create function public.zz_leave_trace() returns boolean language plpgsql security definer as
      $$ begin insert into public.zz_trace values (1); return true; end $$;
    alter table public.zz_probe enable row level security;
    grant select on public.zz_probe to authenticated;
    create policy zz on public.zz_probe for select to authenticated using (public.zz_leave_trace());
  `)
  try {
    const run = await take()
    expect(of(run, "ordinary").tables["public.zz_probe"].read).toBe("error 25006")
    // The broken table does not spoil the others.
    expect(of(run, "ordinary").tables["public.employees"]).toEqual(of(before, "ordinary").tables["public.employees"])
    expect((await sql().query("select count(*)::int as n from public.zz_trace")).rows[0].n).toBe(0)
  } finally {
    await sql().query("drop table public.zz_probe; drop table public.zz_trace; drop function public.zz_leave_trace()")
  }
})

it("records rights only on a prod target", async () => {
  const run = await takeRun({ target: "prod", url: DB_URL })
  expect(run.tables).toBeNull()
  expect(run.people[0].tables).toBeUndefined()
})
