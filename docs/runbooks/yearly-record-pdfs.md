# Yearly record PDFs: running the job by hand

A yearly record is made in two stages (#1845):

1. The `yearly-record` edge function makes the Excel files as soon as a Super Admin presses
   **Make yearly record**.
2. The job in `scripts/yearly-record/` prints the signed forms to PDF in a browser, uploads them as
   zip files and publishes the record.

On production the job runs by itself: `.github/workflows/yearly-record-pdfs.yml`, every hour, or
**Run workflow** on that page to start it now. It needs the `PROD_SUPABASE_SERVICE_ROLE_KEY` secret.

## Running it from a computer (staging)

Nothing runs it for staging on a schedule. Run it from a clone of the repository.

1. Once per computer: `pnpm install`, then `pnpm exec playwright install chromium`.
2. In the staging app, sign in as a Super Admin, open Settings > Yearly record, pick the year and press
   **Make yearly record**. Wait until it says the PDFs start within the hour.
3. In Git Bash, from the repository folder, give the project and its service role key (Supabase
   dashboard > staging project > Project Settings > API keys). Typing the key at the prompt keeps it
   out of the shell's history.

   ```bash
   export YEARLY_RECORD_SUPABASE_URL=https://fpjxdyowngpnovotbzqi.supabase.co
   read -rsp "Staging service role key: " YEARLY_RECORD_SERVICE_ROLE_KEY && export YEARLY_RECORD_SERVICE_ROLE_KEY
   echo
   node scripts/yearly-record/run.mjs run
   ```

4. It prints how long each record took and how many PDFs were made. Then close the terminal.
5. Revert `src/router.ts` if starting the app's server changed it: `git checkout -- src/router.ts`.

The job reads only those two settings. It never falls back to an env file, so it cannot work on a
project you did not name. It reads the project's records, and writes only the yearly record's own
rows and files.

## When something is wrong

| The screen says | What to do |
|---|---|
| The PDFs did not start | No job picked the record up or was working on another for three hours. Check the workflow's page, then make the record again. |
| Making the PDFs stopped part way | The job was cut off. Make the record again. |
| The PDFs could not be made | The stage could not run at all. The message on hover says why. The last good record is still there. |
| Some PDFs could not be made, so the last record was kept | The new try made fewer PDFs of a form, and failed more, than the current record, so the current record and its files stay. Print the listed numbers from the app to find the cause, then make the record again. The job's workflow run shows as failed. |
| Records listed as "could not be made" | Open each in the app and print it. A missing signature or Packing List file is the usual cause. Fix it, then make the record again. |

The job's log shows totals only, because the repository is public. Nothing about a record is in it.

## How long a full year takes

Add a line for each full year. The first line is staging, run from a computer.

| Date | Year | PDFs | Could not be made | Time |
|---|---|---|---|---|
| 2026-12-28 | 2026 (staging) | 60 | 0 | 23 seconds for the Excel files, 1 minute 46 seconds for the PDFs |
