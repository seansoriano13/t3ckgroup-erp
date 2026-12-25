# Release 1.107.0: staging to production

What ships: everything on `staging` since 1.88.3, versions 1.89.0 to 1.107.0. It replaces the older draft
release #1896, which stops at 1.101.0 and puts the app before the database. Close that one.

**Order: database, then edge functions, then the app.** The new app asks the database for everyone's Access
Groups (`my_access()`). Without them it cannot tell who may open what. The live app (1.88.3) keeps working on
the new database, so nothing breaks while you wait between steps.

**Keep steps 4 to 7 close together**, outside office hours if you can. In between, HR cannot change anyone's
access on the old employee form, and an employee added there gets no group.

The commands below are for a terminal with the GitHub CLI. The Actions tab does the same, except for the two
workflows that do not have a Run button there until this release is on `main`.

## What stays out

`20270130110000_1853_remove_switches.sql` deletes the old access switches. It is named in
`supabase/held-from-prod.list`, so the production migration step skips it, and says so in its log. The live app
and any browser still open on it need those switches. Take the line out of the list in a later release, once
everyone has been on the new app for a while.

A rehearsal on a copy of production on 2026-12-24 ran the other 42 migrations in 2 seconds, with that one held
back. Everybody ended up in a group.

## Before the day

- [ ] The pull request that adds this file is merged into `staging`, with its checks green. Without it, the
      production step would also run the migration above.
- [ ] Rehearse again if anything else was merged into `staging` since. It only reads production.
      `gh workflow run cutover-rehearsal.yml --ref staging`
- [ ] Add the repository secret `PROD_SUPABASE_SERVICE_ROLE_KEY`. The yearly record's PDF job runs every
      hour once the app is on `main`, and cannot work without it. Nothing else needs it, so it can come later.
- [ ] Send the department heads the note about commission Sales totals.
- [ ] Nothing half-finished is on `staging`. #1914 (commission policy) is not part of this release; leave it
      open until after.

## The day

1. **Write down the live build.** Vercel > Production > the current deployment (`7329df6`, 1.88.3). It is what
   you switch back to if the app misbehaves.
2. **Back up production.** Push a branch named `backup/release-1.107.0`. Download the file from the run right
   away: GitHub deletes it after 1 day.
3. **Start the access comparison.** Wait until its log says `Run the production migration step now`, then leave
   it running. It only reads, and prints counts, never names.
   `gh workflow run access-compare.yml --ref staging -f target=prod`
4. **Run the database step**, from `staging`. In the log, check that it says the held file was held back, and
   that the push finished.
   `gh workflow run migrate-prod.yml --ref staging -f confirm=apply`
   - Red at the ledger check: nothing was changed. Stop and read the file names it lists.
   - Red in the middle of the push: the migrations before it stay. The live app keeps working. Fix forward with a
     new migration, never by editing one that ran.
5. **Read the access comparison.** It must end green, with nobody's access changed. Red: do not go on. The app
   that is live does not use the groups yet, so nobody is affected while you look.
6. **Deploy the edge functions.** New: `yearly-record`, `accreditation-files`, `send-accreditation-email`,
   `accreditation-file-cleanup`. Changed: `odoo-opex-report`, `manage-employee-password`.
   `gh workflow run deploy-edge-functions.yml --ref staging -f environment=prod -f confirm=deploy`
7. **Merge `staging` into `main`** with a merge commit. Vercel puts it live at once. This is the release.
8. **Look at it as yourself, then as someone else:**
   - [ ] You sign in, and What's New shows 1.107.0.
   - [ ] Settings > Access: your groups, and those of two people whose access you know.
   - [ ] Commission > Pool shows the same totals as before the release.
   - [ ] One SOR, one IPAS and one Purchase Request open.
   - [ ] An ordinary employee opens the Dashboard, My Tasks and Commission, and sees only their own commission.

**If the app is bad:** in Vercel, promote the build from step 1. The old app works on the new database, so leave
the database as it is. Restoring the backup is the last resort: it wipes what people entered since.

## After it is live

None of these are filled in by the release. Until they are, the screen says so or nothing happens.

- [ ] Settings > Approvers: who approves Supplier Accreditation, and who is on Commission Management.
- [ ] Commission > Formula: who holds each Position. Until then those shares stay with the company.
- [ ] Employee Directory: move the Super Admins to the Executive department.
- [ ] Settings > Beta tags: take the tag off Commission and Accreditations once they have settled. The tags on the
      tabs inside a page (Computation, Releases, Forms, Access, Yearly record) are in the code (`beta: true`).
- [ ] Files > Forms: HR adds the blank copies, codes and revisions.
- [ ] Supplier emails: follow `docs/accreditation-email-setup.md`. Until then Purchasing copies the supplier's
      link and sends it by hand.

## Known faults that ship with it

Found by clicking through staging on 2026-12-25. None blocks the release.

- Accreditation > Link Odoo supplier: the list of matches is cut off inside the small window. Scroll in it.
- The same search only finds partners that Odoo marks as a company and as a supplier. A supplier without both
  marks cannot be linked, so its IPAS keeps saying Not accredited. Set them in Odoo first.
- Commission > Computation cuts the last digit on a 1280-pixel-wide screen. It is fine at 1366 and wider.
- A cancelled application still shows its certificate number and date. The IPAS label is right: Not accredited.
