# Handover: Facilities (spec #782), paused 2026-12-23 18:30 Manila

Remove this file before `integrate/facilities` goes to staging.

**Goal:** the whole spec on `integrate/facilities`, reviewed, then merged to **staging** in one PR. Not to main: Sean
has put release 1.101.0 on hold.

## Where each ticket stands

| Ticket | Branch | State |
|---|---|---|
| #1854 page, ticks, history, Settings | merged into `integrate/facilities` | Done and checked |
| #1855 the day's task | `facilities/1855-task` | WIP commit. Database part passes (18 tests beside #1854's 18). 1 screen test fails |
| #1856 reports | `facilities/1856-reports` | WIP commit. Database part passes (21 beside #1854's). 1 unit test fails |
| #1816 map (Scale model) | `facilities/1816-map` | WIP commit. Database part passes (28 beside #1854's). 7 page tests fail |
| #1857 skip, extra jobs | not started | Starts from `integrate/facilities` once #1855 is merged |

The builders were stopped mid-work. Nobody has reviewed the three WIP commits yet.

### Left on #1855
- `src/test/pages/facilityTaskLink.test.jsx`, "keeps the app's description while ungraded, and saves the rest": the save is never called.
- Lint, then merge the integration tip.

### Left on #1856
- `src/utils/facilityHistory.test.js`, "still says something for a kind added later": it uses `report_closed`, which is a real kind now. Use an invented kind.
- `supabase/schema/staging.sql` is not refreshed. Check the screens at 375 px. Lint.

### Left on #1816
- `src/test/pages/facilitiesMap.test.jsx`: the mock of `officeModel` needs a `default` export, or the import must change.
- Remove the debug lines: `MAPERR` in `OfficeMap.jsx`, `MAPERR2` in `OfficeModel.jsx`.
- `supabase/schema/staging.sql` is not refreshed.
- Not done: the look in a real browser (1440x900, 1280x720, 375x812, light and dark), and the proof that `three` is its own chunk loaded only on /facilities.

## After the four tickets
1. Merge #1855, #1856 and #1816 into `integrate/facilities`, one at a time. They touch the same few files (page index, AreaDetails, service, history words, schema mirror). Refresh the mirror after the last one.
2. Build #1857.
3. Merge `origin/staging` in. Watch #1853 (retiring the old access switches), being built elsewhere: it changes the access engine. If a migration newer than 20270201 has landed on staging, re-stamp ours; they have run nowhere yet.
4. Code review (skill `code-review`) of `origin/staging...integrate/facilities`; fix everything in one go.
5. One changelog entry, delete this file, open the PR to staging with "Closes" lines, wait for every check, merge.
6. On staging: load the office map in Settings > Facilities as a Super Admin, set floors, run a full day on a phone, then close the tickets with a comment.

## Private, never in this repo
The office layout file (`office-map-layout.json`), the floor plans and the chosen design are kept privately by Sean. The map can be built and tested without them, on an invented layout.

## Testing on another computer
The four small test databases exist only on Sean's main PC. Elsewhere use the normal local stack (docs/local-development.md, `pnpm test:db:only <file>`), or push and read the PR checks. Where the design below says "rig", read that.

---

# The design every ticket follows
The spec and tickets win if this disagrees with them. Read them with `gh api repos/seansoriano13/t3ckgroup-erp/issues/<n> --jq .body`.

## Working rules
- Your own worktree and branch, based on the tip of `integrate/facilities` (check with git log first; reset onto it if not). `pnpm install --frozen-lockfile --prefer-offline` takes 12 s. Copy `.env.local` from D:/Sean/t3ckgroup-erp if a tool needs it; never commit env files.
- Read AGENTS.md, CODING_STANDARDS.md, DESIGN.md (Primitive catalog, Pages, laptop band), docs/migrations.md, CONTEXT.md. Build with the `tdd` skill.
- Never touch D:/Sean/t3ckgroup-erp (Sean works there) or another worktree. Never write to staging or prod, no pushes, no PRs, no issue edits.
- The repo is PUBLIC. No staff names, no money, and **no office layout: no room positions, no floor numbers for areas, no floor plan names beyond the area names already in the spec**, in code, tests, fixtures, comments or commit messages. Tests use invented rooms ("Room A") and an invented rectangle layout.
- Docker cannot run here. Database tests run on a native Postgres "rig". You get one instance number N. From your worktree root:
  `R="<rig folder>/rig.sh"`
  `bash "$R" reset N` (staging schema + your migrations, 1 s; needed after editing a migration) then `bash "$R" test N <policy test files>`. SQL: postgresql://postgres:postgres@127.0.0.1:553N2/postgres. "NEW FAILURES" must be empty. The rig has no real storage service: test storage rules with SQL (`set local role authenticated` + jwt claims) instead. If a server stops, `bash "$R" up N`. Never use another instance.
- The PC is shared: run only the test files you touch, `--maxWorkers=2`, one run at a time. Never the whole suite; GitHub runs that.
- `pnpm lint:primitives` and eslint on changed files must pass. Revert incidental changes to src/router.ts unless your ticket adds a page (then commit the generated route), and always the line-ending noise in the navigation snapshot.
- Do NOT edit src/data/changelog.json (written once at the end).
- Schema mirror: after your migration is final, `LOCAL_DB_URL=postgresql://postgres:postgres@127.0.0.1:553N2/postgres node scripts/db-snapshot.mjs staging --from-local` (never without LOCAL_DB_URL), then `node scripts/schema-lint.mjs`. Commit supabase/schema/staging.sql.
- Never edit another ticket's migration once merged. Every migration is safe to run twice; prove it by running the file twice on the rig. Never raise errcode 40001. Table DDL first, then a line `-- Functions`, then the rest (the fake test database reads only up to that marker, and needs `)` and `;` closing CREATE TABLE on its own line).
- Timestamps: #1854 20270201090000, #1855 20270201100000, #1856 20270201110000, #1816 20270201120000, #1857 20270201130000 (add 100 for an extra file).
- Commit messages name the ticket and end with: Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>. Merge the integration tip into your branch before reporting. Report briefly: what was built, tests run with counts, what was not run, any deviation.

## Words (CONTEXT.md glossary, added by #1854)
Area (a place that gets cleaned; not a Venue, which is booked), Facilities staff (people with the Facilities right). Status words exactly: Clean, Not yet, Needs cleaning, Skipped, Not due today. On a past day "Not yet" reads "Not cleaned".

## Database design (names are fixed so tickets fit together)
**Access:** right `facilities` (label Facilities, one level) and Access Group key `facilities`, name Facilities, giving it at full. When the group is first created, and only then, put active employees of sub_department 'FACILITIES MGMT' in it. Checks: `has_access('facilities')`. It has no old switch: do not add one to employees or ACCESS_SWITCHES; `holds()` in src/utils/permissions.js must answer false (not throw) for a right without a switch when accessRights is missing. HR may give it (existing rule already allows). A Super Admin does NOT tick unless in the group.
**#1854 tables**
- facility_areas(id uuid, name text, floor smallint null check 1..50, weekdays smallint[] null = every day, else ISO 1=Mon..7=Sun, sort_order int, active bool default true, retired_at timestamptz null, map_room text null, created_at). Unique (lower(name), coalesce(floor,0)) where active. Seeded with the spec's area names, floor null ("HR sets the floors").
- facility_area_days(area_id, work_date date, status text check in ('clean','skipped'), done_by uuid, done_at timestamptz, skip_reason text null, primary key(area_id, work_date)). One row = the area was handled that Manila day. No row = not yet. So a new day is empty by itself.
- facility_events(id, area_id null, work_date date null, kind text, actor_id uuid null, detail jsonb default '{}', created_at default clock_timestamp()): the history line for EVERY action (ADR 0061), old -> new in detail. `kind` has no check constraint so later tickets add kinds. Kinds in #1854: ticked, unticked, area_added, area_changed, area_retired, area_restored, areas_reordered. Later: skipped, unskipped, reported, report_joined, report_closed, report_reopened, report_taken_back, job_added, job_changed, job_removed, map_saved.
- RLS: any active signed-in employee selects all of them; nobody writes directly (revoke; writes only through security definer RPCs with search_path set, caller checks, 42501 and a plain sentence).
**#1854 RPCs**
- facilities_today() returns date = (now() at time zone 'Asia/Manila')::date.
- facilities_tick(p_area, p_date), facilities_untick(p_area, p_date): need the right; p_date must equal facilities_today(), else "The day has changed. Refresh the page." (a page left open overnight must not tick the new day). Ticking a clean area again is a quiet no-op that keeps the first person. Ticking a skipped area makes it clean. An area not due today may be ticked. A retired one may not. Untick deletes the row; the events keep the history.
- facility_area_save(p_id null=new, p_name, p_floor, p_weekdays, p_map_room), facility_area_set_active(p_id, p_active), facility_areas_reorder(p_ids uuid[]): HR and Super Admin. No event when nothing changed.
**Later tickets hook in with triggers and own RPCs, never by redefining facilities_tick/untick**, so #1855, #1856 and #1816 can be built at the same time:
- **#1855**: tasks.facility_date date null; unique index on tasks(logged_by, facility_date) where facility_date is not null; a trigger refuses a signed-in person's direct change of facility_date. `_facilities_sync_task(p_employee, p_date)` called by an AFTER INSERT/UPDATE/DELETE trigger on facility_area_days for old and new done_by.
  * Category 'CLEAN UP' (insert it if missing: description CLEAN, department OPERATIONS, sub_department FACILITIES MGMT). Priority LOW. reported_to = the one unique head as src/services/headResolver.js resolveHead does; if none or several, the reported_to of that person's latest CLEAN UP task when still active; else null.
  * Description, plain text: "Cleaned: A, B." / "Skipped: C (reason)." / "Not done: D, E." one per line, only lines that have something; the names in list order. "Not done" = due areas nobody handled. start_at/end_at = first and last tick by that person. When the task is new its status is INCOMPLETE.
  * It goes to grading (status 'AWAITING APPROVAL') when every active area due that day is clean or skipped: then everyone's task of that day. Or by pg_cron at 16:01 UTC (`facilities-close-day`, guard like other cron migrations) which submits every INCOMPLETE facility task with facility_date < today, so a missed run catches up. Once submitted it stays submitted, and keeps being updated until graded.
  * The heads must be told once, at submission, not at the first tick. The approval engine's AFTER INSERT trigger `_approval_observe_task` opens an Approval and tells heads for INCOMPLETE; while the day is running write with the transaction-local setting approval.engine='on' (restore the earlier value after), and let the status change to AWAITING APPROVAL go through the observer, which opens the Approval; then send the same TASK_AWAITING_APPROVAL notice the app sends on submission (see taskMutationService.updateTask) to `_approval_task_grade_people`. Prove by test that the head gets exactly one notice, the Approval exists, and the head and HR can answer it with the existing RPCs.
  * All ticks undone: status 'DELETED' (off every list); a new tick brings the same row back. Graded = status COMPLETED or NOT APPROVED, or evaluated_by set: never touched again, whatever is ticked. If a person deleted or converted it by hand, a new tick may revive a deleted one.
  * task_activity lines: created, submitted (system), in the shape taskActivityService.addSystemEvent writes.
  * App: a link "See the day in Facilities" in the task window (TaskDetails) and in the Approval Center review of that task, to /facilities?date=YYYY-MM-DD. The description of such a task is not editable by hand while it is ungraded (the app writes it): say so on hover only.
- **#1856**: facility_reports(id, area_id, status open|closed|taken_back, created_at, closed_by, closed_at, closed_how 'button'|'tick', after_photos jsonb) with a unique partial index: one open report per area. facility_report_people(report_id, employee_id, note, photos jsonb, created_at, taken_back_at, pk(report_id, employee_id)); the first reporter is a row here too, a second report joins. RPCs: facilities_report(p_area, p_note, p_photos), facilities_close_report(p_report, p_date, p_after_photos) (needs the right; also ticks the area when it is not clean that day), facilities_take_back_report(p_report). A trigger on facility_area_days closes the open report when a row becomes clean; an untick reopens a report closed by that same tick when no other is open. Private bucket facility-photos (images only, 10 MB), any employee reads, uploads only under their own employee id folder; use privateFileService. Photos max 5 per person.
  * Notices: FACILITY_REPORT to everyone holding the right except the reporter (first report only, a join adds no second notice), FACILITY_REPORT_DONE to everyone on the report except the closer. reference_id = area id. Register both in src/utils/notificationTargets.js -> /facilities?area=<id>.
  * Needs cleaning beats every other status until closed or ticked, across days.
- **#1816**: facility_maps(floor smallint pk, layout jsonb, updated_at, updated_by); any employee reads, saved only by facility_map_save(p_floor, p_layout) (Super Admin, size-capped, shape-checked, event map_saved). The layout is private data and lives only there. See map.md.
- **#1857**: facilities_skip(p_area, p_date, p_reason), facilities_unskip(p_area, p_date); facility_jobs(id, work_date, employee_id, name, created_at, updated_at, removed_at) with facility_job_add/rename/remove (own jobs, until that day's task is graded). Redefines _facilities_sync_task from #1855's version: adds "Extra jobs: X, Y." and counts a job as work (a day with only jobs makes a task; only skips make none), start/end cover jobs too.

## App design
- Route /facilities (src/pages/facilities/index.jsx), nav key `operations.facilities`, label Facilities, in Operations, for everyone. Address: ?date=YYYY-MM-DD (left out = today; a bad or future date falls back to today) and ?area=<id> opens that area.
- src/services/facilitiesService.js reads the tables and calls the RPCs; `src/utils/facilityStatus.js` holds the one pure function that answers an area's status from area, day row, open report and date. List, details and map all use it.
- Page anatomy: PageShell; heading with the date (previous, next, Today, and a date picker), counts by status. The list groups areas by floor ("1st floor", "2nd floor", then "No floor yet"); areas not due today sit in a closed "Not due today" group. Row: name, status word with icon, who and when. For Facilities staff a large tick button (at least 48 px, right side, reachable with the thumb), pressing again undoes it. Optimistic, with the real answer after.
- Area details: from 1024 px a panel at the right of the list (it swaps in place, with "All areas" back); below that a ModalShell window. Same content component. It shows the status, the actions, and the history for that area, newest first, today and before, in plain words.
- Leave a clear slot in the page for the map (#1816): from 1024 px the map takes the left and the list/details the right, 320-360 px; on a phone the list stays the main view.
- Refresh on open and on return (refetchOnWindowFocus true, staleTime 0). Not live.
- Settings > Facilities, in "People and schedule" right after Venues, HR and Super Admin: components/settings/FacilityAreaManager.jsx, copying VenueManager part by part (add, rename, reorder, On/Off = retire and restore) plus floor and schedule (Every day, or chosen weekdays).
- Red is reserved (DESIGN.md): Mark clean may be the page's primary button; statuses use green / neutral / amber like StatusBadge.
- No extra confirm steps, no approvals, no standing why-text (hover only).

## After #1854 (merged)
- Read supabase/migrations/20270201090000_1854_facilities.sql, src/components/facilities/, src/pages/facilities/index.jsx, src/services/facilitiesService.js, src/utils/facilityStatus.js and facilityHistory.js, src/test/stubs/facilitiesRpc.js and the 1854 policy test before writing anything. Reuse `_facilities_assert_may_tick`.
- New history kinds get their words in facilityHistory.js. facilityStatus() already takes the open report as its third argument.
- #1855, #1856 and #1816 are built at the same time by three people. Keep edits to shared files (page index.jsx, AreaDetails.jsx, facilitiesService.js, FacilityAreaManager.jsx, facilityHistory.js, the glossary) small and additive; put new things in new files.

## Office map (#1816): the Scale model Sean chose
Source of the chosen design (PRIVATE, never commit data.js or anything copied from it): <private folder>/source/ (model.js = the three.js model, app.js + page.html = labels, legend, panel). Open designs/office-map-designs.html to see it.
- Port model.js to a React component, src/components/facilities/OfficeModel.jsx (+ officeModel.js for the three.js part), loaded with React.lazy so `three` is in its own chunk fetched only on /facilities. Add `three` to dependencies.
- It draws whatever `facility_maps.layout` holds. No room, wall or furniture position in code. Layout shape (version 1): { version:1, size:[w,h], ground:[[x,y,w,h]], walls:[[x1,y1,x2,y2,thickness,gaps?]], columns, doors, dashed, rails, voids, stairs, ladder?, items:[[type,x,y,w?,h?]], rooms:[{ key, name, x,y,w,h, label:[x,y], icon }] }. `segs` (wall pieces after door gaps) are computed in code, not stored. An unknown item type is skipped, never an error.
- An area is tied to a room by facility_areas.floor + map_room (= room key). A room with no area draws plain with its name and no status, and is not clickable. An area with no room shows only in the list.
- Status colours and words come from facilityStatus.js, the same as the list. Light and dark follow the app's theme (useTheme), using Radix steps read from CSS variables rather than hex where a colour is a UI colour; material colours of the model may be constants.
- Tabs: one per floor that has a map, plus "Both floors" when two or more. Zoom in, zoom out, reset, drag to turn. Render on demand only (no running loop). Dispose everything on unmount. prefers-reduced-motion respected. No WebGL or no layout: the map is simply not there and the list takes its place.
- Labels are real buttons over the canvas (keyboard reachable), collapsing to the status icon with a tooltip when the room is small.
- Settings > Facilities: each area gets a "Room on the map" select (rooms of its floor), and a Super Admin gets "Office map": pick a JSON file per upload holding { floors: { "1": layout, "2": layout } }; saving ties areas to rooms of the same name (case ignored) when they have none, and says which rooms have no area.
