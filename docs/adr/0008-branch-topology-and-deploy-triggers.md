# Branch Topology and Deploy Triggers

We need `main` and `staging` to have stated, stable roles instead of accumulating work by habit, because the two drifted 37 commits against 45 in opposite directions before anyone noticed — nothing prompted a check, so the fix became a large conflicted merge instead of a series of small ones.

`staging` is the permanent integration branch: everything accepted but not yet released. `main` is stable — what is deployed to production. Work lands on `staging` first and reaches `main` on release, never the reverse except a deliberate hotfix.

Two Vercel projects watch this one GitHub repository, and both auto-deploy on push with no gate in between: `t3ckgroup-erp` follows `main` and serves `www.t3ckgroup-erp.online`, `t3ckgroup-erp-staging` follows `staging`. This was not obvious from the repository alone — a push to `main` reached real users immediately, before anyone had reviewed the change on staging, because nothing in the repo said a push to `main` was a production deploy. It was rolled back from the Vercel dashboard and `main` was reverted to match.

The mitigations:

- **This document**, so "push to `main`" is never treated as a low-stakes action again.
- **`scripts/hooks/pre-push`** warns (never blocks) when `main` is ahead of `staging`, listing the commits — the moment drift is created is the cheapest moment to notice it.
- **Migrations move through the same topology**, enforced by CI rather than habit: pushing `staging` applies pending migrations to the staging database automatically; production only applies through a manually triggered workflow. See the "Database migrations" section of `AGENTS.md`.

What this does not solve: nothing here stops a push to `main` from deploying instantly. That is Vercel's git integration, not something this repository controls, and changing it is a deliberate choice for whoever owns the Vercel projects — not assumed here.

## Update, 2026-12-03: only `main` and `staging` build

"Two Vercel projects watch this one repository" had a second cost: every push to every branch built twice, once per project. From 2026-11-19 to 2026-12-03 that was 1,280 builds, 1,088 of them previews, and the monthly credit was gone by 30 November.

Set on the Vercel projects, so it also covers branches cut before this change:

| Setting | `t3ckgroup-erp` | `t3ckgroup-erp-staging` |
|---|---|---|
| `previewDeploymentsDisabled` | `true` | `true` |
| `resourceConfig.buildQueue.configuration` | `WAIT_FOR_NAMESPACE_QUEUE` (one build per branch, newest commit next) | same |
| `resourceConfig.buildMachineType` | `elastic` (moves to a bigger machine if a build runs out of memory) | `basic` (2 cores, half the price per minute) |

`vercel.json` says the same in `git.deploymentEnabled`, as a second lock if a project setting is ever reset or a third project is linked.

The team's spend alert was lowered so an email comes early. It must stay **alert only**: "pause projects" would take the production app offline when the limit is reached.

We chose no previews over "previews for pull requests only" because almost every branch here gets a pull request, and `pnpm dev:staging` shows the same thing for free. We did not add an Ignored Build Step for docs-only commits: it can also skip the redeploy that picks up a changed env var, such as the maintenance switch.
