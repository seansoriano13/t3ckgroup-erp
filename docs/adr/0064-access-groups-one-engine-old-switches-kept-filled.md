# ADR 0064: Access Groups, one engine, old switches kept filled

## Status
Accepted (2026-12-23). Spec #1830, first built in #1831. Follows the shape of ADR 0057.
Amended by #1853: the old switches are retired, so points 3 and 4, and the last sentences of point 8,
describe how it was until then. See "The switches retired" below.

## Context

Access was given by switches on the employee record. A switch is all or nothing, the checks that read
them are spread over database rules, functions and screens, and nobody can see in one place what a
person can open.

## Decision

1. **Groups, the way Odoo does it, not one role per person.** A right comes from code. An Access Group
   is a named set of rights, each at View only or Full access. A person can be in several, and has
   what all of them give. What no group gives is refused. A deleted employee has nothing.
2. **One definition in the database.** Every check asks the engine's tables on each call. Nothing is
   kept in the sign-in token, so taking someone out of a group works at once. `has_access(right,
   level)` is the question for new checks; the helpers that already answered for one kind of access
   keep their names and mean Full access.
3. **The old switches stay and are kept filled** from the groups, in the same transaction, so a check
   that has not moved yet gives the same answer. A switch is on when the person has that right at Full
   access, so View only never opens a write.
4. **Only the engine writes a switch.** A signed-in person's direct change is refused with an error.
   Writes with nobody signed in (migrations, the service role, seed scripts), a new employee's switches
   and the staging role simulator on their own row are copied into the starting groups instead.
5. **HR and Super Admins change who is in a group.** Only a Super Admin gives or takes Super Admin,
   leave management or Flow editor. HR cannot change their own Purchasing, Finance or Logistics.
6. **Each change leaves a history line** (ADR 0061) in `access_log`, and in the Activity Log when a
   person made it.

7. **A Super Admin makes and changes groups on screen** (#1837). The Super Admin and HR groups cannot be
   removed or lose their own right. Nobody signed in can leave no active Super Admin, by any route; the
   database takes one lock and checks after the change.
8. **A starting group may be removed or changed.** An old switch turned on for a right its starting group
   no longer gives is refused with an error rather than dropped. A new row's default Task Flow is just
   left off.

## Considered options

- **One role per person.** Rejected: most people need a mix, and every mix would become a new role.
- **Rights in the sign-in token.** Rejected: a removed right would last until the next sign-in.
- **Replace the switches at once.** Rejected: dozens of rules and screens read them; they move in
  batches and the switches are retired last (#1853).

## The switches retired (#1853)

- **The Access Groups are the only record of access.** Nothing in the database, the app, the edge
  functions or the scripts reads a switch. A signed-in person who writes one is refused.
- **Two migrations, for two releases.** `20270130100000` stops filling the switches and adds
  `full_access(employees)`; `20270130110000` drops the columns.
- **The app reads access under one name, `accessRights`.** For the signed-in person it is what
  `my_access()` answers, with levels. On anybody else's row it is the computed column `full_access`
  (`select=name,accessRights:full_access`), which leaves View only out. `utils/permissions.js` answers
  about the first, `utils/personAccess.js` about the second.
- **The engine remembers what it last acted on** in `access_last_synced`, where it used to compare
  with the switches.
- **The staging role switcher** joins and leaves the HR and Super Admin groups with `access_simulate`.
- **Policy tests may still describe a person by a switch.** `src/test/policy/support/switchFixtures.js`
  adds the columns to the test database only and turns them into groups.
- The old names live on in two places, on purpose: the lint rule that refuses them, and
  `scripts/lib/accessGroups.mjs`, which reads a seed dump or a database from before the engine.

### Releasing it to prod

Release 1.101.0 brings the engine and was cut before these two migrations.

1. The release after it brings the app of #1853 and `20270130100000`. **`20270130110000` stays
   out of that release**: a copy of the app opened before it still reads the columns. It is held back by
   `supabase/held-from-prod.list`. The app needs
   `full_access`, so run the migrations before the new app goes live, not after.
2. `20270130110000` goes in a later release, once everyone has reloaded. After it, the app cannot be put
   back to a version from before #1853.

## Consequences

- The starting groups are found by their `key`, which never changes; their names can.
- The helpers run once per row in policies, so each asks its question in one query over the
  `_access_held` view: a function calling a function is planned again on every call.
