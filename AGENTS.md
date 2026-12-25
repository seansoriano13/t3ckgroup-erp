## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in `seansoriano13/t3ckgroup-erp`, managed via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context layout — one `CONTEXT.md` + `docs/adr/` at the repo root, created lazily as needed. See `docs/agents/domain.md`.

### UI Primitives

Anything in `src/components/ui/` is a **Primitive**. Never write raw `<button>`, `<input>`,
`<textarea>`, `<select>`, `<label>`, `<table>`, `<img>`, `<a>` or a hand-rolled full-screen
modal outside that folder — use the Primitive. The catalog is DESIGN.md → Components →
"Primitive catalog" (what to use, its props, what it replaces). If no Primitive fits,
**stop and ask the maintainer**; don't hand-roll a workaround. **Never disable the lint rule**
(`eslint-disable`) for this. There is no baseline: `pnpm lint:primitives` fails on any raw
covered HTML (CI blocks on it). See `docs/adr/0025-one-primitive-system-enforced-by-lint.md`.

Every routed Page renders through **PageShell** (`ui/PageShell.jsx`), directly or through a
layout that does; PageHeader renders only inside it. `local/require-page-shell` enforces
this in the same gate and can't be disabled inline either. See DESIGN.md → "Pages" and
`docs/adr/0029-pages-share-one-skeleton-pageshell-and-page-types.md`.

### Branch topology

`staging` is the permanent integration branch — everything accepted but not yet
released. `main` is stable: what is actually deployed to production (Vercel deploys
every push to `main` immediately, no gate — see `docs/adr/`). Work lands on `staging`
first; it reaches `main` on release, never the other way except a deliberate hotfix.

When `main` is ahead of `staging` — legitimate for a hotfix, but a state someone should
decide about rather than let sit — `scripts/hooks/pre-push` warns on push and lists the
commits. It only warns; it never blocks.

**Purchasing is built on `integrate/purchasing`, not `staging`.** The
purchasing module (#209's tickets onward) lives on one long-lived branch,
checked out in its own worktree (`../t3ckgroup-erp-purchasing`), so `staging`
stays releasable for bug fixes. Commit each ticket straight onto
`integrate/purchasing` (`feat(purchasing): … (#NNN)`), with its tests green and,
for a schema ticket, the policy tier too. Never commit purchasing work to
`staging` or branch a purchasing ticket off it.

- **Keep it current:** after every push to `staging`, merge `staging` into
  `integrate/purchasing`. Merge, never rebase: the branch is pushed.
- **It lands once, as a complete slice** (first slice: the #209 block, #303–#314
  and #318). Re-stamp its migrations to sort after staging's newest one: they
  have never been on `staging` or `main`, so this is not the rename the
  migration rules forbid. Then open a PR `integrate/purchasing → staging`, so
  the migration gate and policy tests run before anything reaches the staging
  database.
- **Short soak:** merge to `staging` only when it can ship to `main` within 2–3
  days. A bug found in that window is fixed on `staging` and ships with it; a
  `hotfix/*` off `main` is for a production outage only.
- **One local Supabase stack** serves both worktrees: `pnpm db:reset` when you
  switch between them, or the other branch's migrations are in the way.

### Vercel builds cost money

Vercel bills every build, rounded up to a whole minute. In November 2026, 1,280 builds in
two weeks used up the plan's credit; 1,088 of them were branch previews.
Now only two branches build: `main` on `t3ckgroup-erp`, `staging` on
`t3ckgroup-erp-staging`. Every other branch builds nothing.

- **Never turn previews back on**: not in the Vercel project settings, not by adding a
  branch to `git.deploymentEnabled` in `vercel.json`. To look at a branch, run
  `pnpm dev:staging` (staging data) or `pnpm dev` (local data).
- **Never run `vercel`, `vercel deploy` or `vercel --prod`**, add a deploy hook, or link
  another Vercel project to this repo, unless Sean asks for it.
- **Merge to `staging` in batches.** Merge ready PRs one right after another, and let
  docs and tracker PRs wait to go in with a code merge. Vercel runs one build per branch
  at a time and skips to the newest commit, so a batch costs two or three builds.
- **Change env vars first, all together, then redeploy once.**
- **When asked about the bill**, start with
  `vercel usage --scope seanxiety --group-by project`, then the deployment count per branch.

The settings and the reasons are in `docs/adr/0008-branch-topology-and-deploy-triggers.md`.

### Local-first development

Default to the local Supabase stack (see "Local development" below) for
anything that touches data — testing a fix, checking a query, exploring the
schema, reproducing a bug. `STAGING_DB_URL` and `PROD_DB_URL` in `.env.local`
exist only for the specific scripts that already use them
(`scripts/db-snapshot.mjs`'s drift checks, `scripts/seed-dump.mjs`'s
read-only pull, `scripts/db-ledger-check.mjs`'s ledger diff, and
`scripts/demo-purchasing-setup.mjs`, which reads prod and writes only to staging — reaching
either database any other way, including an ad hoc query to "just check
something," is not part of the local workflow.

The daily recovery copy (spec #1829, `.github/workflows/daily-backup.yml`) also reads prod, and only
reads it, because a copy kept outside Supabase has to be made from the real data:

- `scripts/db-copy.mjs run` dumps the whole database and counts its rows in one read-only transaction.
- `scripts/files-copy.mjs run` lists uploaded files in a read-only transaction and downloads each new
  one. It needs the service role key for the private buckets, and only ever sends GET with it.

The restore tools for that copy (`docs/runbooks/restore-from-recovery-copy.md`) are for a real recovery
and can **write** to the target they are given. They refuse any target that is not on this computer
unless it is named with `--into-project <ref>`, and prod also needs `--this-is-prod`. Never run them
against prod or staging unless Sean asks for that recovery.

- `scripts/restore.mjs database` fills a new, empty project; `table` adds `recovery.<table>` beside a live table.
- `scripts/files-restore.mjs put-back` reads the target's file list and uploads files into its storage.

The yearly record's PDF job (spec #1845, `.github/workflows/yearly-record-pdfs.yml`,
`scripts/yearly-record/`) also reaches prod. It reads the signed records of a year, with their signatures
and Packing List files, to print them. It writes only the yearly record's own rows and the
`yearly-records` bucket. It uses the service role key, and its public log holds totals only
(`docs/runbooks/yearly-record-pdfs.md`).

When Sean asks to check live data, use `pnpm db:query <prod|staging> -e "<sql>"`
(`--describe <table>` lists columns). It runs read-only and prints short tables;
write no one-off `pg` script for this.

Schema changes follow the same principle one level up: CI applies
migrations, never a developer machine or an agent acting as one (see
"Database migrations" immediately below) — `supabase db reset` against the
local stack is how a migration gets proven, not how it reaches staging or
production.

### Database migrations

Read `docs/migrations.md` before you touch `supabase/migrations/`, the migration ledger or
`supabase/schema/`. Three rules hold even before you read it: the migration set is
append-only (never rename, renumber, reorder or edit a migration that is on `staging` or
`main`); CI applies migrations, never a developer machine or an MCP tool (`apply_migration`,
remote `execute_sql`); author and prove every migration on the local stack.

### Local development

Read `docs/local-development.md` for setup, resets, seed data, the magic login and the
local edge functions. `pnpm dev` talks to local Supabase only; edge functions run locally
too, with real Odoo reads when `supabase/functions/.env` holds the Odoo secrets.

Uploads are the one path that leaves Supabase: `storageService` sends them to
Cloudinary, except when the Supabase URL is the local stack. Then they go to the
local `attachments` bucket (`supabase/config.toml`), so `pnpm dev` never writes
to the company's Cloudinary account (issue #894).


### History lines

Every action a user takes leaves a history line on the record (who, what, when, old → new), written by
the database function that makes the change. Any new or changed write path needs one: the rule is in
`CODING_STANDARDS.md` ("History lines"), the reasons in ADR 0061.

### Review standards

`CODING_STANDARDS.md` holds the judgement rules the reviewer applies: the render path must not throw, migration review points, data access, changelog wording. Read it when a change touches one of those.

### Changelog updates

Whenever you complete a task that changes the application's behavior or UI, you must add an entry to `src/data/changelog.json` before pushing to origin. 
This ensures all users see a "What's Changed" announcement modal on their next login. Keep the descriptions high-level, simple, and easy to understand for non-technical users.

### Shell on Windows

In the Bash tool write paths with forward slashes (`/d/Sean/t3ckgroup-erp`). Backslashes are swallowed and leave stray files in the repo root. Put scratch output in `scratch/` (gitignored).

### Running tests

Never run the whole suite (`pnpm test`, `pnpm vitest run`) while working. It is about 670
files (plus the separate policy tier), one forked process each, and each page test boots jsdom, MSW and a fake database
parsed from the migrations: about 20 minutes on a 4-core machine. Run only what you
touched:

- a folder or file: `pnpm vitest run src/components/ipas`
- everything that imports your change: `pnpm vitest run --changed HEAD` (or `HEAD~N`
  after committing); widely shared files such as `StatusBadge` still take ~10 minutes
- pure logic only: `pnpm test:unit`

`pnpm preflight` runs the tests your branch can reach; `pnpm preflight --full` runs them all. CI runs the
full suite on every pull request. A test that
fails only in the full run and passes alone is load flake; say so, don't chase it.

### Pushing to staging

Pushing to `staging` auto-applies pending migrations to the staging database and
deploys the staging site, so a finished feature or bug fix goes through a fixed
routine first: run `pnpm preflight` and walk `docs/pre-staging-checklist.md`. The
mechanical gates (lint, tests, build, and — when `supabase/migrations/**`
changed — the local schema check `migration-gate.yml` runs) are in `preflight`;
the checklist adds what CI can't see, chiefly a smoke test on seeded data and
reconciling any `[auth]` change in `supabase/config.toml` against the staging
Supabase dashboard, which a deploy does not touch.
