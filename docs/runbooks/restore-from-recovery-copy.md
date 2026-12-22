# Restore from the recovery copy

The recovery copy is made every day and kept in Cloudflare R2, outside Supabase (spec #1829). This page says how to bring the data back. Read the whole page before starting.

**This repository is public.** Never paste a password, a key, a file name, a link or a record into an issue, a commit or a job log.

## Before you restore anything

A restored database holds live triggers, cron jobs and web calls. It must not send real emails or messages, or call prod or Odoo.

- `restore.mjs` brings cron jobs back **switched off**. Leave them off until the new project is the one people use.
- Vault secrets are not restored, so the database does not know any web address to call.
- Do not give a test copy any function secret (Odoo, push, Cloudinary, cron) and do not deploy edge functions to it.
- Give a test app only the new project's address and keys.
- For a drill, also cut the database off the internet before restoring. On Linux, after `supabase start`, with `eth0` replaced by the name `ip route show default` gives:

  ```bash
  sudo iptables -I DOCKER-USER -o eth0 -j DROP
  docker exec <database container> bash -c 'timeout 8 bash -c "exec 3<>/dev/tcp/1.1.1.1/443"' && echo "STILL OPEN, stop" || echo "cut off"
  ```

  Undo it afterwards with `sudo iptables -D DOCKER-USER -o eth0 -j DROP`.
- The restore tools refuse any target that is not on this computer unless you name it with `--into-project <ref>`. Prod also needs `--this-is-prod`.

## Who holds the password

The password is `BACKUP_PASSPHRASE`. A GitHub secret cannot be read back, so it must also be kept outside GitHub and outside Supabase, in a password manager, by:

- the business owner, and
- the developer who looks after the app.

**Without it no copy can be opened, and there is no way to recover it.** The business owner also holds the sign-in for the Cloudflare account. If the password is changed, older copies still need the old one, so keep both.

## What you need

- A Linux computer (or WSL on Windows) with git, Node 22, pnpm, Docker and the Supabase CLI 3.7.0 or newer (an older one makes sign-in tables that lack columns prod has). The steps were tried on Linux only.
- This repository, then `pnpm install --frozen-lockfile`.
- An R2 access key for the bucket (make a **read only** one in Cloudflare), the endpoint and the bucket name.
- The password.
- Disk space. The files are several gigabytes; the database dump is small.

Set these in the terminal. `read -rs` keeps secrets out of the shell history.

```bash
export R2_ENDPOINT=... R2_BUCKET=...
read -rs R2_ACCESS_KEY_ID; export R2_ACCESS_KEY_ID
read -rs R2_SECRET_ACCESS_KEY; export R2_SECRET_ACCESS_KEY
read -rs BACKUP_PASSPHRASE; export BACKUP_PASSPHRASE
```

## 1. Get the database copy

```bash
node scripts/db-copy.mjs open latest ~/recovery
```

This saves `<stamp>.dump` and `<stamp>.manifest.json` (the row counts taken with the dump). For an older day, give its stamp instead of `latest`. These are plain real data: delete the folder when done.

A monthly copy, or any copy without this code, opens with openssl:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in copy.dump.enc -out copy.dump
```

## 2. Restore everything

The target must be new and empty. The command refuses a database that already has tables in `public`.

**A local stack.** In a new, empty folder outside this repository (the repository's own config would run the migrations first):

```bash
mkdir -p ~/drill/supabase
printf 'project_id = "recovery-target"\n[db]\nmajor_version = 17\n' > ~/drill/supabase/config.toml
supabase start --workdir ~/drill
export RESTORE_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
node scripts/restore.mjs database ~/recovery/<stamp>.dump
```

**A new Supabase project.** This has not been tried on a hosted project, only on a new local stack. Create it with Postgres 17. Copy its session pooler connection string (port 5432).

```bash
read -rs RESTORE_DB_URL; export RESTORE_DB_URL
node scripts/restore.mjs database ~/recovery/<stamp>.dump --into-project <new project ref>
```

The command restores the app's own tables with their owners and permissions, the sign-in accounts, the storage buckets and file list, the policies and triggers, and the cron jobs (off). It lists what it left out, compares row counts with the manifest and ends with `PASS` or `FAIL`.

Left out on purpose: the new project's own migration history for sign-in, storage, realtime and database webhooks; realtime's own messages and publication (`supabase_realtime_messages_publication`); storage's vector tables, which the project's owner may not write; Vault secrets; cron run history; queued web calls.

If it stops part way, throw the target away and start again with a new one.

## 3. Put the files back

After step 2, with the same terminal:

```bash
export RESTORE_SUPABASE_URL=<the target's API address>
read -rs RESTORE_SUPABASE_SERVICE_ROLE_KEY; export RESTORE_SUPABASE_SERVICE_ROLE_KEY
node scripts/files-restore.mjs put-back            # add --into-project <ref> for a new project
```

It uploads every file the restored database lists in Supabase storage. It can be run again.

**Cloudinary files are not put back by this.** The records keep their Cloudinary links, so nothing is needed while the Cloudinary account exists. If the account is lost:

```bash
node scripts/files-restore.mjs export-cloudinary ~/recovery/cloudinary
```

This saves every Cloudinary file under its old path. Uploading them to a new account and rewriting the links in the database is **not automated and has not been tried**.

## Restore one table

This never changes the live table. It puts the copy's rows in `recovery.<table>` beside it.

```bash
node scripts/db-copy.mjs open latest ~/recovery
read -rs RESTORE_DB_URL; export RESTORE_DB_URL
node scripts/restore.mjs table ~/recovery/<stamp>.dump public.<table> --into-project <ref>
```

For prod add `--this-is-prod`. Then compare and copy back only the rows you need, for example:

```sql
insert into public.<table>
select * from recovery.<table> r
where not exists (select 1 from public.<table> t where t.id = r.id);
```

Triggers run on that insert and may send notifications. Drop the side table when done: `drop table recovery.<table>;`. If the table itself was dropped, restore the whole copy into a local stack and take it from there.

## Get back one file

By its place in Supabase storage, by its Cloudinary link, or by the row that links to it:

```bash
node scripts/files-restore.mjs get <bucket>/<path> ~/recovery/one
node scripts/files-restore.mjs get "<cloudinary link>" ~/recovery/one
node scripts/files-restore.mjs get <table>.<column> <row id> ~/recovery/one
```

Each file is checked against the index before it is saved. A file deleted in the app is still found. If it was replaced, the newest stored version is given.

## Set again in a new project

The copy does not hold these:

- **Vault secrets**, with `select vault.create_secret('<value>', '<name>');`. The app needs `project_url` (the new project's address) and `cron_secret`; see `select name from vault.secrets;` on the old project or in the dump for the others. **Tested:** the drill found that none of the 5 stored secrets open in another database, because they are locked with the old project's key.
- **Edge functions**: deploy them (workflow "Deploy edge functions") and set their secrets: `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_CLOUD_NAME`, `CRON_SECRET`, `ODOO_ADMIN_TOKEN`, `ODOO_API_KEY`, `ODOO_DB`, `ODOO_URL`, `ODOO_USERNAME`, `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`.
- **Sign-in settings** in the dashboard: site address and redirect addresses, the recovery email template, email sending (SMTP), the Google provider, and the "before user created" hook (`public.hook_before_user_created`).
- **Keys**: the app's `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel (then redeploy), and the GitHub secrets `PROD_DB_URL` and `PROD_SUPABASE_SERVICE_ROLE_KEY`. Everyone has to sign in again; passwords stay the same.
- **Database and project settings** made by hand in the dashboard (compute size, network limits, backups).
- **Cron jobs**, last of all: `select jobid, jobname, active from cron.job;` then `select cron.alter_job(<jobid>, active => true);`. The restore switches every job off; to see which were on, read the `active` column of `pg_restore --data-only --schema=cron --table=job --file=- <stamp>.dump`.

## Keeping the daily copy running

GitHub switches off scheduled workflows in a public repository after 60 days without activity, and sends no failure email because nothing runs. After a quiet period open **Actions, Daily recovery copy** and switch it back on. Scheduled workflows run only from `main`.

## The drill

Push a branch named `recovery-proof/<anything>`. The workflow "Recovery restore drill" restores the newest real copy on a throwaway GitHub runner, cut off from the internet, checks it, and signs in to the app and opens a record with its files. It prints only pass or fail, counts, sizes and times. Run it after a large change to the database, then delete the branch.

## How long it took

Measured by the drill on 2026-12-22, on a GitHub runner, with a 19 MB dump (234 tables, about 265,000 rows) and 707 Supabase files (252 MB):

| Step | Time |
|---|---|
| Start a new, empty local stack | under 1 to about 1 minute |
| Download and unlock the database copy | a few seconds |
| Restore everything | about 15 seconds |
| One table | about 2 seconds |
| One file | about 10 seconds |
| Put all Supabase files back | 2.5 to 4.5 minutes |
| **The whole drill, with all its checks** | **6 to 9 minutes** |

This is the time to get the data back, not the time to get the business back. Creating a hosted project, the settings in "Set again in a new project", deploying and checking come on top and have not been timed. `export-cloudinary` (about 7,500 files, 3 GB) was not timed; the first copy of all files took 52 minutes.
