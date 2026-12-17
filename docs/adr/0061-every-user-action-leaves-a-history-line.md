# ADR 0061 — Every action a user takes leaves a history line on the record

## Status
Accepted (2026-12-17), set by the maintainer while grilling the Activity Status
(an Activity that happened is no longer cancelled to say so).

## Context

Asked whether setting an Activity's Status should be limited to certain people, the
maintainer chose no limit and an audit trail instead, and made that a rule for the whole
ERP: "every action that will be created by user is logged". Today some records keep a
full history (IPAS events, Transmittal chat lines, Activity events) and others keep only
their latest state, so "who changed this, and from what?" has no answer on them.

## Decision

- Every create, change and delete a person makes leaves a **history line** on the record:
  who, what, when, and old → new for a change. A reader can follow it without the code.
- It lives where the record keeps its history (its events table, its chat or timeline),
  and also in the Activity Log (`system_audit_logs`) when the module already writes there.
- The database function that makes the change writes the line in the same transaction, so
  no screen, script or direct API call can skip it. A screen may word it; it does not own it.
- Loose rules beat gates: where the team asked for no limit on who may act, the history
  line is what keeps the action accountable.
- New and changed work follows this now. An older feature catches up when it is next
  touched; nothing is retrofitted in bulk.

## Consequences

Reviews check for the history line (CODING_STANDARDS.md, "History lines"). Each new
write path costs a few lines of SQL and a policy test that reads the line back. Records
gain a "what happened" answer without asking a developer. The first user is the Activity
Status (`set_activity_status`): a `meeting_request_events` row with the old and new
Status, an Activity Log line, and a notice to the people on the Activity.
