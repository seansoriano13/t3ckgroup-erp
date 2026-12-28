#!/usr/bin/env node
/**
 * The made-up people a release reel is recorded with, on the LOCAL database only. The mock cast in
 * docs/mock-employees.md carries real colleagues' names, and a seeded database carries real work,
 * so neither may be in a recording: the repo is public.
 *
 *   npx supabase db reset                    # an empty local database (pnpm db:reset puts the seed back later)
 *   node scripts/release-reels/cast.mjs      # adds the people; safe to run again
 *
 * Sign in as ana@demo.local, hugo@demo.local and so on, with the password `demo`.
 */
import { fileURLToPath } from "node:url"
import pg from "pg"
import { setStartingGroups } from "../lib/accessGroups.mjs"
import { readChangelogVersion } from "./version.mjs"

/** This computer's database; ERP_DB_PORT and ERP_API_PORT name another copy on it, so several can be filmed at once. */
export const LOCAL_DB = `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.ERP_DB_PORT) || 54322}/postgres`
export const LOCAL_API = `http://127.0.0.1:${Number(process.env.ERP_API_PORT) || 54321}`
export const DEMO_PASSWORD = "demo"
export const demoEmail = (who) => `${who}@demo.local`

export const CAST = {
  ana: { name: "Ana Demo", department: "SALES", role: "SALES EXECUTIVE", rights: ["sales", "task_flow"], sil: 95, offset: 12 },
  hugo: { name: "Hugo Demo", department: "SALES", role: "SALES DIRECTOR", head: true, rights: ["sales", "task_flow"], sil: 95 },
  ben: { name: "Ben Demo", department: "OPERATIONS", sub: "WAREHOUSE", role: "WAREHOUSE STAFF", rights: ["task_flow"], sil: 57, offset: 4 },
  cara: { name: "Cara Demo", department: "OPERATIONS", role: "OPERATIONS MANAGER", head: true, rights: ["task_flow"], sil: 95 },
  dan: { name: "Dan Demo", department: "OPERATIONS", sub: "PURCHASING", role: "PURCHASER", rights: ["purchasing", "task_flow"], sil: 95 },
  leo: { name: "Leo Demo", department: "OPERATIONS", sub: "TECHNICAL", role: "TECHNICAL SPECIALIST", rights: ["task_flow"], sil: 95 },
  ella: { name: "Ella Demo", department: "ADMIN", sub: "FINANCE", role: "ACCOUNTING STAFF", rights: ["finance", "task_flow"], sil: 95 },
  finn: { name: "Finn Demo", department: "ADMIN", sub: "HR", role: "HR OFFICER", rights: ["hr", "leave_management"], sil: 95 },
  gina: { name: "Gina Demo", department: "ADMIN", sub: "ADMIN", role: "ADMIN OFFICER", rights: ["task_flow"], sil: 95 },
  ivy: { name: "Ivy Demo", department: "EXECUTIVE", role: "GENERAL MANAGER", head: true, rights: ["super_admin"], sil: 95 },
}

/** Runs `work(client)` on the local database. */
export async function db(work) {
  const client = new pg.Client({ connectionString: LOCAL_DB })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/** Refuses a database that holds anyone but the made-up people (and the empty stack's own dev login). */
export const assertOnlyDemoPeople = () =>
  db(async (client) => {
    const { rows } = await client.query("select count(*)::int as others from public.employees where email not like '%@demo.local' and email <> 'dev@local.com'")
    if (rows[0].others > 0)
      throw new Error(`The local database holds ${rows[0].others} people who are not made up. Run "npx supabase db reset", then "node scripts/release-reels/cast.mjs".`)
  })

async function addPerson(client, who, person) {
  const email = demoEmail(who)
  const had = (await client.query("select id from auth.users where email = $1", [email])).rows[0]
  const id =
    had?.id ??
    (
      await client.query(
        `insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, created_at, updated_at,
           confirmation_token, recovery_token, email_change_token_new, email_change, phone_change, phone_change_token,
           raw_app_meta_data, raw_user_meta_data, aud, role)
         values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', $1, extensions.crypt($2, extensions.gen_salt('bf')), now(), now(), now(),
           '', '', '', '', '', '', '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated')
         returning id`,
        [email, DEMO_PASSWORD],
      )
    ).rows[0].id
  if (!had) {
    await client.query(
      `insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
       values (gen_random_uuid(), $1::uuid, $1::text, jsonb_build_object('sub', $1::text, 'email', $2::text), 'email', now(), now(), now())`,
      [id, email],
    )
  }
  await client.query(
    `insert into public.employees (id, email, name, department, sub_department, role, employment_status, is_deleted, is_issued_password,
       is_head, sil_hours_balance, offset_hours_balance, last_seen_changelog_version)
     values ($1, $2, $3, $4, $5, $6, 'Regular', false, false, $7, $8, $9, $10)
     on conflict (id) do update set name = excluded.name, department = excluded.department, sub_department = excluded.sub_department,
       role = excluded.role, is_head = excluded.is_head, sil_hours_balance = excluded.sil_hours_balance,
       offset_hours_balance = excluded.offset_hours_balance, last_seen_changelog_version = excluded.last_seen_changelog_version`,
    [id, email, person.name, person.department, person.sub ?? null, person.role, Boolean(person.head), person.sil, person.offset ?? 0, readChangelogVersion()],
  )
  // The version above is the newest, so What's New never opens over a recording.
  await setStartingGroups(client, id, person.rights)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await db(async (client) => {
    for (const [who, person] of Object.entries(CAST)) await addPerson(client, who, person)
  })
  await assertOnlyDemoPeople()
  console.log(`${Object.keys(CAST).length} made-up people are ready. Password: ${DEMO_PASSWORD}`)
}
