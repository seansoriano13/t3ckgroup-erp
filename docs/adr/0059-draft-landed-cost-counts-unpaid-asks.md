# ADR 0059 — The Draft Landed Cost counts what is asked for but not paid yet

## Status
Accepted (2026-12-10), grilled with the maintainer on a request from Purchasing
(TGIPAS_061, TGIPAS_058).

## Context

An IPAS's Landed Cost counted only payments and charges already recorded. An ask (a
Charge or Freight added as "For payment") added nothing until Finance recorded it as
paid. On TGIPAS_061 a large Freight ask sat unpaid, so the Landed Cost on screen was
missing a cost everyone already knew about. Purchasing asked to see a "draft landed
cost" before payment, and the "final and confirmed" one after.

## Decision

Landed Cost stays one figure, the same on every screen, in one of two states: **Draft**
or **Final**.

- The Draft counts every open Charge or Freight ask at its asked amount. When the ask
  is paid, the amount paid takes its place. An ask in the PO's currency is turned into
  pesos at the IPAS's Forex rate. An ask in any other currency is left out, and the
  draft says so.
- It is Final only while all three hold: Purchasing has marked it final (LC Odoo
  Done), every payment has its pesos, and no ask is open. Purchasing may mark it final
  with an ask still open; it reads Draft until the ask is paid. A new ask after that
  turns it back into a Draft.
- Section 3 may be sent and approved on a Draft, as it already could while pesos were
  missing. Any change to the figure clears it, as before.
- Filing waits until no ask is open, because a filed IPAS is frozen and an open ask
  could never be paid on it.
- The screen says only "Draft" or "Final", with one line saying why a draft is still a
  draft. "Provisional" and "Estimate" are retired.

Why one figure and not two (a Draft beside a paid-only Landed Cost): markup and income
are read from Landed Cost, and two numbers would leave people to pick the wrong one. A
figure that leaves out a known Freight is a worse basis than one that counts it at the
asked amount.

## Consequences

The figure moves more often: opening, changing or withdrawing an ask changes it, and so
clears an approved section 3. A payment recorded at a different amount from its ask
changes it again. The S0 Evaluation and the SOR summary see the Draft too, marked as a
Draft. An ask in a third currency is not counted until it is paid in pesos.
