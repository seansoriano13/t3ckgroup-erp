# ADR 0066: The PO date picks the Commission Cycle, the client's payment picks the release

## Status
Accepted (2026-12-23), from the commission policy grilling. Changes the joining rule of spec #1605.

## Context

The policy names two halves of the year and a release for each, but not which date puts a sale in a half.
The app used only the Full Collection date. Most clients are government offices. Their standard contract
terms allow weeks to inspect and up to 60 days to pay, and national offices may pay much later.

## Decision

- The **Contract Date** (the PO date) puts an SOR in a Commission Cycle.
- An SOR joins its cycle's release only when it was fully collected by that release's Collection Cut-off.
  Collected later, it joins the next release. Nothing is dropped, and nothing is paid before the client pays.
- Who earns is read from two different days: the Position Holder on the **Contract Date**, and whether the
  person is Regular on the day the release is **approved**.

## Considered options

- **Full Collection date only** (as first built). Rejected: the sale starts with the PO, and two sales won the
  same week could land in different cycles.
- **A longer wait after each cycle**, so that nearly every client has paid. Rejected: people whose clients pay
  early would wait most of a year, and the months first proposed left some POs in no cycle.
- **Pay on the PO date.** Rejected: the company would pay before it is paid.

## Consequences

- An SOR needs both dates before it can join a release.
- Position Holders need the days they started and ended.
- The cut-off is kept on each release, so a change of month does not need new code.
- A client may keep back part of the contract until the warranty ends (#1912). The SOR is collected without it,
  and that part joins a release by the day the client returned it, under the same rule. Both parts are cut from the same whole, which the fixed copy of the first line approved keeps.
- The client may return it in several payments (#2028). The first part of an SOR is on one release ever; the part kept
  back has at most one line on each release, for every payment that joined it. `commission_release_line_payments` links a
  payment to its line with the payment as its key, so none can be on two. A line pays the rounded share up to and
  including its payments, less the same for the lines before it. The order is the order the releases were made in, not
  the day of the payment: only the newest release can be a Draft, and payments join and leave only its line, so a line
  that is Approved or paid outside the app never moves, and a payment recorded late comes after it.
- A part marked paid outside the app fixes the whole as an Approved release does (#2028): its line keeps the figures in
  `outside_whole`, and every other part is cut from the first whole that was fixed. Lines marked before that have no copy.
