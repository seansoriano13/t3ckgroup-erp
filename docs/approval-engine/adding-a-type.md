# Adding a new Approval type

The approval engine (spec #1508, ADR 0057) is the only way anyone answers an Approval. Since #1529 the database
refuses every other way: a signed-in person who writes a module's answer fields directly, or calls a removed
answer function, gets the error `AP403` "This has to be answered through its Approval". This page lists what a
new type needs, in the order to build it.

Look at an existing type while you read. Request approval is the smallest (one step, a list of people):
`supabase/migrations/20270101100000_1509_approval_engine.sql`. Activities show a module with its own statuses:
`20270101171000_1515_approval_activity.sql`.

## Words

- **Type**: one kind of thing that needs approving, such as `request_approval` or `overtime`. A row in
  `approval_types`.
- **Step**: one place in the order where someone is asked, such as `head` then `hr`. A row in `approval_steps`.
- **Approval**: one record's run through the steps. A row in `approvals`; every answer is a row in
  `approval_answers`, and a changed or taken-back answer stays as history with `cleared_at` set.
- **Apply**: the type's function that writes the answer into the module's own fields, in the same transaction
  as the answer.
- **Observe**: the trigger on the module's table that follows changes the module makes by itself (a new
  round, a cancel), and refuses an answer written any other way.

## 1. The migration

One new migration, safe to run twice (`if not exists`, `on conflict do nothing`, `create or replace`).

1. **The type and its steps.** Insert into `approval_types` (`key`, `module`, `label`, `no_blocks`,
   `can_change`, `notify_base`) and one row per step into `approval_steps` (`key`, `position`, `word`,
   `who_kind`, `who_ref`, `answers`, `people_needed`, `enabled`, `locked`).
   - `people_needed` 2: Apply runs only on the second yes. What must hold for the first one is checked before the
     answer is taken, in the type's own branch of `_approval_answer_as` (see `commission_release`, #1901).
   - `who_kind` is `list` (an approver list, `who_ref` names it), `head`, `hr`, `record_person` or `access`.
   - `no_blocks`: `true` if a no stops the module, `false` if it only warns.
   - `can_change`: whether an answer can be changed or taken back later.
   - `notify_base` gives the notice types `<base>_NEEDED` and `<base>_ANSWERED`.
2. **The type's own functions**, named `_approval_<type>_*`:
   - `describe(record)`: the record's facts the engine shows and checks (its title, reference, who filed it).
   - `apply(record, step, answer, reason, detail, actor)`: writes the answer into the module's fields. Raise
     an error here for any module rule ("already decided", "the balance cannot cover it"); the engine then
     saves nothing.
   - `card(record)`: what a card or a list row shows.
   - `can_read(record)`: who may see the Approval (the same rule as the record).
   - `step_people` and `person_on_step`, if a step asks someone other than a list, a head or HR.
3. **The shared dispatchers.** Add a `-- >>> TYPE BRANCH: <type> (#issue)` block to each of `_approval_describe`,
   `_approval_apply`, `_approval_card`, `_approval_can_read`, `_approval_step_people` and
   `_approval_person_on_step`, calling the type's functions. The list is fixed in code: a function name is
   never read from a table. Start from the latest definition of each (in the newest migration that changes
   it), not from an older copy.
4. **Ask.** A trigger on the module's table that calls `_approval_ensure(<type>, record)` when a record starts
   to wait, and `_approval_notify_needed` for the people asked. `_approval_ensure` refuses (`AP403`) a record
   that a person saves already answered by a person, so its error rule must be the same as Observe's (step 5).
   An answer by rule has no person in Describe's `by` (or carries `detail.by_rule`) and still fills in.
5. **Observe.** A trigger that follows the module's own changes (a new round, a cancel, a delete). Where it
   would record a new or different answer, it calls `_approval_reconcile`, which calls
   `_approval_refuse_old_path(<type>)` first. Copy the existing handlers' error rule:
   `exception when sqlstate 'AP403' then raise; when others then <log to approval_errors>`, so the refusal
   reaches the person and any other fault never blocks the module.
6. **A module function that must write the answer fields itself** (for example "record as approved" for a
   leave HR enters on someone's behalf) sets `approval.by_rule` to `on` around its update and back to `off`
   after, like `record_lwop_leave_as_approved`. Only do this for a rule the engine itself would allow.
   This setting switches the guard off for that transaction, so every function that sets it must check
   who the caller is first, and set it back before it returns.
7. **Revoke** EXECUTE on every `_approval_<type>_*` function from `public`, `anon` and `authenticated`. Only
   the engine calls them.

Then refresh `supabase/schema/staging.sql` (`pnpm db:snapshot:local`, or `pnpm db:snapshot:staging` once the migration has run there): the migration gate compares it.

## 2. The app

1. **Services answer through the engine only:** `approvalService.answer({ type, recordId, step, answer,
   reason, detail })` and `approvalService.takeBack(...)`. Never update the module's answer fields from the
   app; the database refuses it.
2. **The Approval Center:** add one entry to `APPROVAL_TYPES` in
   `src/pages/approvals/_components/approvalTypes.js` (`queue`, `label`, `isApprover`, `labels`, `openRecord`
   or `openPath`, and a `Slot` if the review panel needs the type's own details). A type not listed there is
   not shown. A page of its own is the shared `EngineQueue` narrowed with `typeKey`.
3. **The record's own window:** `useRecordApproval` and `ApprovalYourMove` show the steps and the answer
   buttons from the engine.
4. **Notices:** the engine sends `<base>_NEEDED` and `<base>_ANSWERED`. Do not send the same notice from the
   app.

## 3. Tests

1. **Policy tier:** a file `src/test/policy/<issue>-approval-<type>.test.js` that calls `runApprovalContract`
   (`src/test/policy/support/approvalContract.js`) with the type's fixture. The contract checks who is asked,
   the reason rule, two answers at once, changing and taking back, the operator's repair, and that an answer
   given any other way is refused (`oldPath` with `oldPathRefused: true`). Add the type's own rules after it.
2. **Unit and screen tests** run on a fake database that does not run SQL. If a service test answers the new
   type, teach `src/test/stubs/approvalEngineApply.js` its Apply (usually by handing the answer to the module's
   fake function).

## 4. Release

Nothing to switch on: a type is live as soon as its migration runs. Records that were already waiting need an
Approval opened for them; do that in the same migration with `_approval_ensure` for each waiting record.
