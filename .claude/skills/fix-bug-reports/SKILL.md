---
name: fix-bug-reports
description: Scan every open in-app bug report on prod, diagnose each one, fix the real bugs on staging branches, and close the loop with the reporter.
disable-model-invocation: true
---

# Fix bug reports

Turn the open reports on the Bug Reports page into fixes. Every report ends in one of four **outcomes**: _fixed_, _already fixed_, _not a bug_, or _needs the reporter_. The run is done when every open report has its outcome and the user has the summary.

Talk to the user the way `CLAUDE.md` says: short, full sentences, everyday words. Lead with your recommendation.

## 1. Scan

```bash
git fetch origin --quiet
pnpm -s db:query prod .claude/skills/fix-bug-reports/scan.sql --wide
curl -s <live site>/version.json        # the version prod serves now
```

`db:query` is read-only. Ask the user once for the live site address if you do not know it.

If nothing is open, say "No open bug reports." and stop.

For each report, read its whole thread (`select kind, body, created_at from bug_report_notes where report_id = '<id>' order by created_at`). A _reopened_ report goes first: the last fix did not work.

**Screenshots.** Most reports are a screenshot plus one line, often in Taglish. When `files > 0` and not purged, open `<live site>/bug-reports` in the built-in browser (the user is usually signed in there), open the report, and look at each screenshot. If the user is not signed in, ask them to sign in on that page.

## 2. Sort

Give every report a first-guess outcome before any code work:

- **Already fixed** — the report's `app_version` is older than prod's, and `git log` since that version shows a change to that area. Check it on the live site when you can.
- **Not a bug** — a question, a feature request, or the app doing what a settled decision says (check `CONTEXT.md`, the ADRs and memory). A feature request gets a draft ticket, not a fix.
- **Needs the reporter** — you cannot tell what went wrong even with the screenshots.
- **Bug** — everything else. Group reports that share a cause into one bug.

Also look for a fix already on the way: `gh pr list --state all --search "bug-report: <id>"`.

Show the user one table: report (reporter, date, one-line what they saw), outcome, and for each bug a one-line fix plan and size (Small: one layer, about 3 files, no migration; Big: anything else). Recommend an order (most people hit first, reopened first). Ask for **one** go-ahead for the whole batch; the user can drop or change rows. Big bugs that need a product choice go to `grilling` / `to-spec` instead of being fixed here.

## 3. Fix

Each bug follows the `diagnosing-bugs` skill: a _red_ test that shows the user's exact symptom, then the fix, then the test goes green. A bug without a red test is not fixed; it is a guess, and you say so.

Where the work happens:

- One worktree and branch per bug, made by hand from `origin/staging`: `git worktree add ../t3ckgroup-erp-bugfix-<slug> -b fix/bug-report-<slug> origin/staging`. Never work in the shared checkout `D:\Sean\t3ckgroup-erp`: the user edits it live.
- Up to 3 bugs at once, each in a `general-purpose` agent with `model: sonnet`, given its worktree path, the report text, the screenshots you saw (described), and the `diagnosing-bugs` rules. Do small ones yourself.
- A migration follows `CLAUDE.md` → Migrations, and is tested on the staging DB first.
- Run the related tests and lint in the worktree. Push, open a PR into `staging` with the `pr` skill. Its body names each report on its own line: `bug-report: <id>`.
- A bug that blocks people's work on prod right now: tell the user and offer the hotfix path from `CLAUDE.md`. Use it only on their yes.

Merge only when the user says to, and only after every check is green (`gh pr checks <n>`; GitHub here merges red PRs).

## 4. Close the loop

A report is _fixed_ for the reporter only when the fix is live on prod. Until then it stays open.

For each report, draft a short reply to the reporter in plain words (English, friendly, no code talk): what was wrong, what changed, and what to do if it happens again. For _needs the reporter_, the draft asks one clear question. For _not a bug_, it explains kindly.

Show all drafts together. On the user's yes, post them in the browser on `<live site>/bug-reports`: add the note, and press Resolved where the outcome is _fixed_ (live), _already fixed_, or _not a bug_. Posting writes to prod and the reporter sees it, so it waits for that yes every run.

## 5. Report

End with a short table: each report, its outcome, and the PR or ticket number. Then say what is still waiting: PRs not merged, fixes on staging but not yet on prod, questions waiting for a reporter. Remind the user that fixes reach prod only with the next staging→main release, and that the release PR needs every `bug-report:` line copied in.
