# ADR 0060 — The Draft Landed Cost always has a figure, and names what keeps it a draft

## Status
Accepted (2026-12-13), grilled with the maintainer on a request from Purchasing. Builds
on ADR 0059. ADR 0063 (2026-12-21) moved the blank charges to 2 · Payments as "Not asked
yet"; the rules here stand.

## Context

ADR 0059 made the Draft Landed Cost count open asks. Purchasing still saw "Landed Cost
not available" on imports where nothing was paid yet: a foreign-currency PO with no
payment had no rate to turn the goods into pesos, so the whole figure was withheld,
even with a large Freight ask and the charges on record. Blank charges already counted
as zero, but nothing said so on the figure, and the screen told people to fill them in
"so Landed Cost can be worked out", as if they blocked it. The goal is a full picture
of the Landed Cost before the freight is paid.

## Decision

- **Nothing paid yet.** A foreign-currency PO with no payment is converted at the
  Reference Rate of the day the IPAS was raised (Manila date): the latest rate on or
  before that day. It is a Draft and says so, with the rate and its day. Landed Cost
  is unavailable only when there is no such rate at all. The day is fixed, not today,
  so the Draft does not move each morning and clear an approved section 3.
- **Blank charges** count as zero and keep it a Draft. The why line names each blank
  charge, and each open ask, by its kind.
- **Final** only when every charge has an amount and is paid: Purchasing marked it
  final, every payment has its pesos, no ask is open, no charge is blank, and at least
  one payment is recorded.
- **An ask in a third currency** (neither pesos nor the PO's currency) is converted at
  the Reference Rate of the day it was asked, instead of being left out. It is left out
  only when that currency has no rate, and the draft says so.
- The Draft stays a figure on screens only. Nothing in this ERP posts Landed Cost to
  the books (Odoo keeps them), so the draft never reaches stock value.
- A revised bill comes in as a new ask, which turns a Final back into a Draft until it
  is paid, as ADR 0059 already does. Everyone who can see the IPAS sees the Draft.

## Consequences

More IPAS show a figure early, marked Draft. The figure moves when the first payment
is recorded, because the rate actually paid replaces the Reference Rate. An IPAS raised
before its currency has any Reference Rate still reads "not available". Filing and the
LC Odoo Done check on blank charges are unchanged.
