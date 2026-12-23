# ADR 0065: Privacy Masking is enforced by the database

## Status
Accepted (2026-12-23), from the grilling session of 2026-12-09 (spec #1605, ticket #1612).
Supersedes decision 5 ("Monetary Privacy Masking Deferral") of
[ADR 0002](0002-commission-pool-and-strategic-split-rules.md). Decisions 1 to 4 of ADR 0002 stand.

## Context

The browser read every SOR's value and every setting, worked the commission out itself and
hid amounts on screen. The policy says commission figures are confidential, so hiding them on
screen is not enough. Who saw everything also depended on the department name typed on an
employee.

## Decision

- Commission figures are worked out by database functions (`commission_dashboard`,
  `commission_sor_breakdown`), and each returns only what the caller may see.
- Full view: Super Admin, the Commission Management list, Finance access, or (#1901) the Commission
  Final Approvers, who read what they approve. Never a deleted employee. The department name no longer counts.
- Everyone else gets their own amounts and the percentages. A contract value, Commissionable
  Revenue, a pool total, a Department total and another person's amount are left out of the
  data, not blanked. Their Commission Dashboard lists only the SORs they have a share on.
- The Commission Management list is kept with the other approver lists
  (`ipas_signer_lists`, key `commission_management`) and gives no IPAS right.
- The math is that of ADR 0002 decision 1, ADR 0006 and ADR 0048. A policy test compares the
  database figures with `src/utils/commission.js`, which stays the reference for it.

## Consequences

- A head who is not on the list no longer sees Sales totals or their team's amounts.
  *Changed on 2026-12-23:* everyone sees their own Commission Department's total, and the holder of its
  manager position also sees each person in it. The database still leaves out the rest. A department total
  gives away nothing new, since the percentages are open to all.
- (#1903) A head sees the people of an SOR only if they held the manager position on its Contract Date and
  hold it today. A former manager keeps their own amount and the department total of sales won in their days;
  a new one does not see the people of sales won before they started. One SOR may name someone as its own
  holder of the manager position: they head that SOR only.
- (#1903) On a release, the department total is before any adjustment, so it never shows that a co-worker was cut.
- A person's own amount and the percentages are enough to work the contract value back. The
  policy shows people both, and the SOR record already shows the value to those who open it.
  Who can open an SOR, and what the record shows, do not change.
- The commission set-up tables (rates, allocations, splits) hold percentages only and stay
  readable.
- A change to the math is made in two places: the database, and `src/utils/commission.js`
  for the Formula and Computation tabs and Project Evaluation.
