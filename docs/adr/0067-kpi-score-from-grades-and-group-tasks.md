# ADR 0067: A KPI Score comes from task grades and Group Tasks done on time

## Status
Accepted (2026-12-23), from the commission policy grilling.

## Context

The policy lowers a person's commission by their KPI result and lists measures for each department. Most of
those measures are not in the app, so someone would type them for every person, every cycle. Heads already
grade tasks, but most grades are the highest one, and a head who scores their own people has reason to be kind.

## Decision

- One score per person per Commission Cycle: half from grades on tasks and Group Tasks, half from marking their
  part of a Group Task done by its Due Date. An ordinary task has no due date, so it only gives a grade.
- With too few dated Group Tasks, grades count alone. With too few grades, 201 types the score with a reason.
- 201 types every head's score, with the same facts beside it. 101 does it for 201.
- What a grade is worth, and the policy's table, are data a Super Admin edits. They are never in the code,
  because the repo is public.
- People can question a score for 7 days. A score changes only with a reason the person can read.
- No cuts before the cycle that starts on 1 April 2027. Scores show earlier.

## Considered options

- **The policy's own measures.** Put off: most need typing by hand.
- **Grades alone.** Rejected: they barely tell people apart.
- **One score per department.** Rejected: it punishes people for a co-worker's work.

## Consequences

- Group Task due dates now matter for pay, so every move of one is kept with when it was made. A move made after
  the date has passed does not make the task on time.
- A cut stays with the company, so a head gains nothing by scoring low or high.
