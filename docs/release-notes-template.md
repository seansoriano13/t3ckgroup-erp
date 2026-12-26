# Release notes template

For the agent writing the one curated prod `changelog.json` entry. What's New shows only the top entry, so prod users see just this one.

## Steps

1. **Source:** `git log --oneline <last-prod-deploy-sha>..HEAD` (last prod deploy = the `main` commit currently live). Skim PR/issue titles for detail. Read every `feat` and `fix` commit, not only `changelog.json`: some changes never get a What's new entry (2026-11 missed converting a task into a Group Task, #657, this way).
2. **Skip** staging-only entries (`"env": "staging"`) and internal work (tests, refactors, tooling, docs).
3. **Audience:** end users (sales, procurement, HR staff), not developers.
4. **Write:** plain words, short sentences, what changed for them. No ticket numbers, file names, jargon.
5. **Group by area** (e.g. SORs, Tasks, Sales, Settings). One bullet per change; lead with the area name.
6. **Add** on top of `src/data/changelog.json` (no `env` field), via `node scripts/add-changelog.mjs`. Bump the version: a prod release raises the middle number (1.9.99 → 1.10.0), and each staging update after it raises the last (1.10.1, 1.10.2). Title: short, names the release theme.
7. **Big release?** Also rewrite the Release Notes page (`src/components/release-notes/content.js`, ADR 0030 and its 2026-11 amendment), delete the samples it no longer names, and pass `--link /release-notes`: What's New then offers it as its main button, so this entry can stay short. In Git Bash, prefix `MSYS_NO_PATHCONV=1` or the path is rewritten.

8. **A change people should see?** Make a release reel of it with the `release-reel` skill (`docs/release-reels.md`), and pass `--link "/release-notes?reel=<reel id>"`: What's New then opens straight on the reel, with the button "Watch what's new".

## Shape

```json
{
  "date": "YYYY-MM-DD",
  "title": "Release theme",
  "version": "x.y.z",
  "changes": [
    "SORs: what users can now do.",
    "Tasks: what got fixed or easier."
  ],
  "link": "/release-notes"
}
```
