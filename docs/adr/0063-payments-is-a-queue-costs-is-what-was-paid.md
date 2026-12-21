# ADR 0063 — On an IPAS, Payments is a queue and Costs is what was paid

## Status
Accepted (2026-12-21), grilled with the maintainer on a request from Purchasing, and
tried in a local preview first. Changes where ADR 0055, 0059 and 0060 show things; their
rules stand.

## Context

An IPAS had two lists of money. 2 · Payments held the supplier's payments, paid and
asked for together. 3 · Costs held the charges, again paid, asked for and blank together.
To see what still had to be paid, Purchasing read both. A new import also starts with a
blank row for each usual charge, so nobody forgets one; those sat among the real charges
as if someone had left them half done.

A payment typed by hand carried a box, "Does this pay the open item?", because a payment
closes an ask only when it says which one (ADR 0055). It confused the people it was for,
and "Record as paid" opened a separate card ("Charge 1, not saved yet") that repeated what
the request already said.

## Decision

- **2 · Payments is a queue**: every open ask, for the product and for charges alike, most
  urgent first. An ask leaves the moment the payment or charge that pays it is saved, even
  with no proof yet and even when less was paid.
- **3 · Costs shows what is paid**, product and charges in two groups with one total, above
  the Landed Cost. Nothing is added there. A paid row is corrected or removed there.
- **"Record as paid" opens inside the request's own row** and asks only what is new: the
  day, the amount, the proof, and for the supplier the method and bank fees. It saves at
  once. The row already says what it pays, so the question is gone.
- **A payment typed by hand** that looks like something in the queue says so, with one
  click to use it ("Yes, same one"). Left alone, it is saved on its own and the ask stays.
- **The usual charges are reminders**, folded under the queue as "Not asked yet". They are
  still the blank charge rows an import starts with, so the database is unchanged. One
  hides while its kind has an open ask or a paid charge, and comes back when that ask is
  withdrawn, so nothing is deleted on asking.
- **Marking Landed Cost final asks about the reminders left** ("Not needed, mark final")
  instead of refusing. The database still refuses a final with a blank charge, so the page
  removes them first.
- The Draft Landed Cost still counts unpaid asks (ADR 0059) and says why it is a draft. The
  grey unpaid rows leave Costs; one line there names what is not paid yet and leads to
  2 · Payments. The why line names up to three reminders and counts more.

## Considered

- **A pop-up for "Record as paid"**: it covers the queue the person is working through.
- **Deleting the reminder when it is asked for**: withdrawing the ask would lose it, and
  the Chat would say a charge was removed when it was only asked for.
- **One list by date in Costs**: tried in the preview. Two groups answer "how much was the
  product, how much were the charges" without adding up.

## Consequences

The Payment Forecast, the sign-offs, the printed form's sections and the approval rules do
not change. A missing proof or missing pesos is now fixed in 3 · Costs, so the "Your move"
rail and the edit bar lead there. A link to `?edit=payments` opens the form for new rows;
saved ones are under `?edit=costs`.
