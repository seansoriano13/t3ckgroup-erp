# ADR 0030 — Release Notes is a self-serve page for everyone, built only from Sample Data

## Status

Accepted 2026-09-30, from the release-notes grilling session. Supersedes
ADR 0022.

## Context

ADR 0022 built Release Notes as a Super-Admin deck for a TV: one presenter,
keyboard-driven, a generator merging `changelog.json`, a hand-written gap
file and a `gh` issue snapshot into `presentation.json`, a roadmap with
`done / total` counts, and (by amendment) two slides that opened a real
seeded demo SOR.

The deck was never presented. The next release goes to every employee after
a maintenance window, and they are told to go and look at Release Notes
themselves. That changes every premise:

- The reader is any employee, alone, on their own screen or phone, skimming
  for the screens they use — not a room following a presenter.
- The page is read on prod. A live demo SOR would mean seeding a demo flow,
  demo accounts and SORs into prod data, visible in registers and counts.
- Employees do not read ticket numbers or epic fractions; "what is coming"
  is a handful of plain-language items.
- The copy is written per screen, not reused from changelog entries, so the
  generator's merge has nothing left to do.

## Decision

- **Everyone can open it.** It lives at `/release-notes`, open to every
  signed-in employee. Every change is shown to everyone, with a chip saying
  who uses it; admin-only screens are grouped last rather than filtered out.
- **A page grouped by screen, not a deck.** One level-1 tab per section
  (SORs, Tasks, Approvals & Leaves, Retail, Commission, Everywhere, For
  admins, Coming next), scrolled top to bottom; `?tab=` links to one. Tabs
  rather than a side nav because no Page has a left sidebar (ADR 0029), and
  because only the open section's samples mount.
- **Only Sample Data.** Each change is the app's real component rendered in
  its own pre-filled query cache with saving switched off. Nothing on the
  page reads or writes a live record — the ADR 0022 amendment's demo SOR is
  gone, and `seed-release-demo.mjs` with it. Sample Data uses fictional
  people and obviously round figures, and every screen is tagged as sample
  data, so no one reads a sample figure as a colleague's real number.
- **One hand-written content module is the only source.** No generator, no
  `presentation.json`, no `gh`, no `--check`. `changelog.json` is still
  never written by this feature.
- **"Coming next" replaces the roadmap**: a few plain-language items, each
  with its prototype preview where one exists. No ticket numbers, no counts.
- **The What's new popup points here.** The release gets one changelog entry
  whose button opens Release Notes; the individual changes are not
  backfilled into `changelog.json`.

## Consequences

The page cannot fail or leak for a reason outside the repository, and
nothing on it touches prod data. The ADR 0022 rule of no measured impact
still holds.

Copy goes stale when a screen changes after the fact, and there is no
generator to notice: a real component fed Sample Data renders the *current*
screen, so a description written against an older one will contradict its
own sample. (Superseded 2026-11-10, see the amendment below: no one checks
the page when changing a screen, and a sample that breaks is deleted.)

A reader cannot click through a real Stage move. That is the price of
keeping prod clean.

## Amendment (2026-11-10): Release Notes code is throwaway; an Overview first

From the grilling session for the 2026-11 release.

**Release Notes code is throwaway.** Samples still render the app's real
components, because copying screens for the page would bloat the code and the
copies would go stale. But a real screen never bends to keep a sample alive.
When a change to a real component breaks a sample (the release-notes test
fails, or the sample stops rendering), delete that sample from
`sampleRegistry.js` and its file, and the item shows as text only. Do not add
props, `enabled` guards or comments to a real component for Release Notes, and
do not check the page in a browser as part of changing a screen. This replaces
the Consequences line saying that checking the page is part of changing a
screen with an entry. The one test that stays strict is that no sample reads or
writes a live record.

Each release replaces `content.js` and deletes the samples the new content no
longer uses. Git keeps the old ones.

**An Overview tab, then folded rows.** The page opens on an Overview: every
change in the release as one line, grouped by tab, each linking to its row.
In each area tab, new things come first and fixes after; a row shows its title
and who uses it, and unfolds to its text and sample. An "Open all" button
unfolds a whole tab. Considered: a long scroll per tab (the 2026-09 page),
which buried the list of changes under the samples.

**Coming next is dropped while its items ship as Beta.** Purchasing has its own
Purchasing (Beta) tab instead, which says it is still being built.

## Amendment (2026-12-26): Release reels, drawn from recorded screens

Staff do not read the page. The biggest changes of a release now also get a **release reel**: a portrait
walkthrough of one change, about 45 seconds, laid out like the reels people already watch. They sit above
the Overview, and `?reel=` opens one, so What's New can start it straight away.

**No video files.** The app draws the reel with code, so a change of words is a change of text, and the
page stays light. The voice is the only media file, and it loads only when someone turns the sound on.

**Recorded screens, not live components.** A reel plays a recording: the HTML of real screens and the CSS
they used, taken from an empty local database with made-up people. This differs from the samples above,
which render the live component. A sample invites the reader to try the screen as it is now; a reel is a
dated record of a release, must show a dozen states of a screen in order, and must not break when that
screen changes. A recording has no script in it and cannot read or write a live record. One button on a
reel does write: **Ask** sends the reader's own question to IT as a bug report.

**Reviewed before published.** A reel is a draft, seen only on a developer's own computer, until the
maintainer has watched it and said yes (the `release-reel` skill). How it is built: `docs/release-reels.md`.

## Amendment (2026-12-27): People act on reels, and the ERP offers them

The maintainer asked for saving, comments with replies, mentions and sharing on a reel, a way to see how
staff use reels, and the best way to have staff watch one when they open the ERP.

**The page now has records of its own**, but only these: what people do with a reel
(`20270202090000_release_reel_people.sql`). A reel is still a file; a row names it by its id, so retiring
a reel breaks nothing. The samples still read and write nothing.

**Built from what was there.** The mention box, people picker, notices and permission rules are the
app's own. The comments have their own table instead of a Chat, because Chats belong to a record and its
members, and these are open to the whole company. A new comment tells the people who answer Bug Reports,
so a question gets an answer. Taking a comment down keeps the row, with who and when (ADR 0061).

**The reel is already playing in What's New.** A silent picture that moves, with captions, says what
changed before anyone decides to press. It stops partway, so there is something left to see, and one
press goes on from that moment. It is offered once per release. After that a one-row card on the
Dashboard keeps the next unwatched reel, until it is watched or hidden. Turned down: opening the reel
full screen by itself or making people watch before they work (they learn to close it), a notice to
everyone (it buries the notices that need an answer), and asking again each day.

**Use is counted to improve reels, and only Super Admin reads it**, like the Usage tab. A view keeps which
tenths of the reel played, so the Reels tab shows where people stop. An offer keeps whether the person
pressed Watch, so the choice above can be judged by its numbers.

## Amendment (2026-12-27): Help is made of the same videos

The maintainer asked for the written Help & FAQ to become short tutorials for every module. They are the
reels' own recordings, player, comments and counts, on a page of their own (`/help`), because a person
looks for help by question and by page, not by release. A tutorial's moves are data played by one file
(`walk.js`), since hundreds are planned and each would otherwise be code to keep. Its id starts with
`help-`, which keeps the two kinds apart in the shared tables. The written questions stay, one button
away, until a video covers them. How to make one: `docs/help-tutorials.md`.
