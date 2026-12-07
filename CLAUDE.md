when reporting information to me, be short, but use full sentences and everyday words so it is easy to understand.

## Migrations

- Once a migration file has run on staging, never rename or edit it. To fix it, write a new migration.
- Renaming (re-stamping the timestamp) is allowed only before the file has run anywhere, e.g. when another session's migration landed with a later timestamp.

## Staging database

- The staging database is a sandbox. Test there first, and add, change or delete anything in it without asking or warning. Check the target is staging before writing.
- This never applies to prod: no deleting prod data.

## Hotfix path (urgent fix straight to prod)

1. Make a git worktree from `main` (not staging), on its own hotfix branch. Leave the staging checkout alone.
2. Make the fix there. A migration gets a fresh timestamp and must be safe to run twice (`if not exists`, `create or replace`, etc.).
3. Run the tests in the worktree before merging. Pushing to main goes live at once.
4. Merge to main, then run the prod migration by hand (migrate-prod workflow).
5. Right away, merge the same fix into staging, with the same migration file and the same file name.
6. Remove the worktree.

## Specs and tickets

- Every ticket made from a spec is a GitHub sub-issue of that spec. A "## Parent" line in the ticket body is not enough. Link it with the sub-issues API (commands in `docs/agents/issue-tracker.md`).
- After publishing tickets, list the spec's sub-issues and check that every ticket is there.
- Whenever a spec is published, or one comes up that has no sub-issues yet, recommend breaking it into tickets published as sub-issues (`/to-tickets`).
