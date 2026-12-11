# ADR 0057 — One approval engine; each module keeps its own rules and fields

## Status
Accepted (2026-12-07). Builds on ADR 0013 (atomic decisions) and ADR 0040 (the Your move card).

## Context

Ten Approvals were built one at a time: task grade and HR verification, group task rating and HR verification, time off, Activities, IPAS sign-offs, Transmittal checks, Bid Decision, S0 Evaluation approval, Request approval, and the Retail queue. They save answers three different ways and keep history in about five places. Approvers meet a different screen for each, approver lists are set in two Settings tabs, and every new Approval is rebuilt from nothing.

## Decision

1. **The engine owns the yes or no; the module owns what happens because of it.** The engine holds approval types and their steps, approver lists, each record's Approval, and every answer. One database function takes every answer: it checks the person, saves the answer, runs the module's rule (leave balances, grades, filing conditions, line ratings, the bid lock), opens the next step, writes history and notifies. It is one transaction, so a refusal by the module saves nothing.
2. **The module's existing fields stay, and stay filled.** The module's rule writes them in that same transaction. Reports, printed forms, access rules and stage conditions keep reading what they read today.
3. **Answers are never deleted.** An answer taken back is marked cleared, with who and why.
4. **Same rules everywhere:** a Decline or Return needs a reason, every answer is recorded, the people waiting are told. **Each type chooses** whether a no blocks or only warns, and whether an answer can change later. Today's behaviour is carried over type by type; a head's rejection of time off still leaves it for HR to decide.
5. **A Super Admin can change** approvers, extra approvers, block or warn, and whether a step is on, in one Settings > Approvers screen. Approver changes apply at once; step changes apply to new Approvals only. New types come from code, and a step that keeps the app matching Odoo cannot be turned off. Heads and HR are shown there but stay edited on the employee.
6. **One look:** the Your move card in every record, one Approval Center.
7. **All ten switch in one release, after a silent trial.** Each type is off, silent or live. Everything is built and tested on staging first. On prod the types then run silent for one payroll cut-off: the engine follows real answers, changes nothing, tells nobody, and its result is compared with the real one. When every type matches, all ten go live together.

## Considered options

- **Same look and one approver screen, no engine.** Rejected: every new Approval would still be rebuilt, and rules would keep drifting.
- **A designer where a Super Admin draws new Approvals.** Rejected for now: a second flow canvas, with conditions to test, before anyone has asked for a new type. Steps are stored as data, so it stays possible.
- **The engine replaces the module's fields.** Rejected: well over a hundred places in the database read them, and putting the old version back would lose results.
- **One type per release.** Rejected by the owner in favour of one switch; the silent trial is what makes that safe.

## Consequences

- For a while each answer is held twice, in the engine and in the module's fields. The engine's function must be the only writer, and a check that the two agree runs daily until the old paths are removed.
- People with an old copy of the app open still use the old paths on release day, so those paths must feed the engine, and the app must force a reload at the switch.
- The silent trial checks who is asked, in what order, and the outcome. It does not re-run the module's own maths, which is the same code before and after.
- One function now carries every Approval, so it needs its own alarm for errors and load.

## Update (2026-12-11, #1529)

All types went live on prod on 2026-12-10 and the old paths are removed: the old Approval Center pages and review panels, the old decision and queue functions, the Off and Silent modes, the fill-in and the daily agreement check. The engine is the only way a person answers, and the database refuses any other (`AP403`): the Observe triggers stay, but now refuse a signed-in person's answer instead of copying it in. The record pages' own functions (IPAS sign, Bid Decision, Transmittal check) stay as adapters that answer through the engine. An operator's direct write (service role) is still caught and recorded as "old path". The module's fields and all old data are kept. A new type is added as described in `docs/approval-engine/adding-a-type.md`.
