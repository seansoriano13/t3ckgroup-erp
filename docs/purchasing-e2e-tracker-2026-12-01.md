# Purchasing E2E tracker (2026-12-01)

A Playwright pass over **Purchasing**: Purchase Requests (the list, the New Purchase Request form, the request window, Requested Item statuses, delete and restore), the **Canvass** (suppliers, quotes, winners, the "No other supplier" note), the Purchasing Dashboard and the Canvasses list. Run on the hosted staging site (commit `6ed8b7af`) with `playwright-cli`, `run-code` scripts, API calls with each person's own token, and read-only database reads on staging.
Nothing was fixed. This file lists what was found and the fix for each item. The fixes are filed as spec **#1307** and its sub-issues (see the Ticket column).

IPAS, Transmittals and Packing Lists were left out: they had their own sweeps on 2026-11-20 and 2026-11-21. Release Notes and Bug Reports were left out on purpose (being tested now).

**How it was checked**

- 5 mock logins on staging: Jade (Warehouse, no Purchasing, the Requester), Dani (Sales, an outsider to the request), Ayla and Micko (Purchasers), plus read-only database reads for evidence.
- New Direct request through the API and the form: empty and blank title, 121-character title, no items, 51 items, blank product name, quantity 0, −3, 0.001, text, 10^15 and 99,999,999,999, a 5,000-character name, a 50,000-character description, a 500-character unit.
- Role gates as each person: read the request, its items and its chat; post in the chat; add items; take it; name the Buyer; add a member; move a status; write the item and request rows straight to the table; delete; restore; see the Deleted list.
- Status path: skipping steps, a made-up status, Purchased with no or blank P0, Cancel and Cannot source with and without a reason, bulk with no lines and a blank reason.
- Canvass: adding a supplier as Jade and Dani; blank name, bad currency, PHP with a rate, a negative rate, a "valid until" in 1999; quotes with a negative and a huge price, on a cancelled line; a winner with two suppliers, with a blank reason, as Jade and Dani, after a "No other supplier" note; what Jade can read of the money.
- Screens: the Purchase Requests list, the request window, the Purchasing Dashboard (load time) and the Canvasses list at desktop and phone width (390); console errors and failed requests.
- Scripts, screenshots and raw results: `scratch/purchasing-e2e-2026-12-01/` (not committed).
- Cleanup: 4 test requests were made ("E2E TEST purchasing 2026-12-01 safe to delete"). All 4 are deleted; a deleted request stays in the Deleted view by design and cannot be removed for good. The Canvass suppliers, quotes, winner and note were removed. Canvass number CNV_0161 stays used on an empty Canvass. All browsers closed.

**Not covered:** anything that writes to Odoo or needs a real P0: Attach P0, Purchased, Received, Replace, "Is this from your purchase request?" and the delete refusal once a line is purchased. Project requests (opened from an SOR Stage Action). Notifications and the chat bell. The Canvass print. Dark mode; tablet size.

**Environment notes (not app bugs):**

- The only console errors were Google sign-in messages on the login page ("FedCM get() rejects", "Provider's accounts list is empty"). None came from the Purchasing screens. No failed requests on the Purchasing pages.
- The Purchasing Dashboard took 2.3 seconds to load with a warm cache. One cold load was still on "Loading Purchasing Dashboard…" after 6 seconds; it was not seen again.

Severity: **P1** fix before release, **P2** fix in the next pass, **P3** polish.

---

## Summary

| Area | P1 | P2 | P3 |
|---|---|---|---|
| A. Purchase Requests | 0 | 2 | 3 |
| B. Canvass | 0 | 1 | 3 |
| C. Screens | 0 | 0 | 2 |
| **Total (11)** | **0** | **3** | **8** |

Purchasing held up well. Every role gate refused the wrong person, at the screen and at the API: an outsider cannot see, chat on, add to, take or delete a request; a Requester cannot take it, name a Buyer, add members or move a status; nobody without Purchasing can touch a Canvass or see its money; a winner without three suppliers or a note is refused. The worst findings: **items can still be added to a deleted request** (A1); **a purchaser can save a Canvass winner or note under someone else's name and any date** (B1); and **a big quantity shows the raw database error "numeric field overflow"** (A2).

---

## A. Purchase Requests

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| A1 | P2 | Items can be added to a **deleted** request. Chat and every other write is refused, but `purchase_request_add_items` is not. | Jade deleted her request, then `purchase_request_add_items` returned `200 ["149cec12-…"]`. Posting in its chat on the same request gave `403 row-level security`. | Refuse `purchase_request_add_items` (and the other item writes: edit, remove, replace, status) when the request has `deleted_at` set, with "That request was deleted." Add a policy test. | #1308 |
| A2 | P2 | A big quantity shows the raw database error. The form lets 99,999,999,999 through and the toast says **"Error — numeric field overflow"**. The column holds at most 9,999,999,999.99. | Form as Jade: Send was enabled, toast read "Error / numeric field overflow" (`ui-huge-qty.png`). API: quantity 10^15 gave `22003 numeric field overflow`. Text "abc" gave `22P02 invalid input syntax`. | Cap the quantity on the form (and say so under the field), and check it in `purchase_request_add_new_item` / `_add_items` with a plain message: "The quantity is too big." | #1309 |
| A3 | P3 | No length limit on a Requested Item's name, description or unit, or on the delete reason. | Accepted: a 5,000-character name, a 50,000-character description, a 500-character unit (all `200`), and a 26,999-character delete reason (`char_length` read back). The title is capped at 120. | Cap them like the title (for example name 200, unit 30, description 2,000, reason 500), on the form and in the SQL. | #1309 |
| A4 | P3 | The New Purchase Request form marks no field as required. Title, Product and Quantity are required (Send stays off without them) but show no red asterisk. | Form as Jade: no label holds a `*`; Send is disabled with a blank title or quantity 0, −1 or empty. | Add the red asterisk to Title, Product and Quantity (the house rule for required fields). | #1309 |
| A5 | P3 | Taking a request someone else already took answers with HTTP **500**, not a refusal code, so it looks like a server crash in logs and error tracking. | Micko `purchase_request_take` after Ayla: `500 {"code":"55000","message":"…Ayla (staging) is already the Buyer"}`. The message itself is good. | Raise it with a 4xx code (for example `P0001` or `22023`) so PostgREST answers 400/409. | #1308 |

## B. Canvass

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| B1 | P2 | A purchaser can save a winner or a "No other supplier" note **under another person's name and any date**. The browser sends `chosen_by` / `actor_id` and the time, and the database keeps them. A supplier's `created_by` can also be changed later. | As Ayla: winner upsert with `chosen_by` = Micko and `chosen_at` = 2020-01-01 came back `200` with those values; the same for the note (`actor_id` = Micko, `created_at` = 2020-01-01); PATCH of `request_canvass_suppliers.created_by` to Micko returned `200`. When the field is left out, the note is saved with `actor_id: null`. | A `before insert or update` trigger on `request_canvass_winners` and `request_canvass_no_other_supplier` that sets the person to `get_employee_id()` and the time to `now()`; make `created_by` on suppliers read-only after insert. Add a policy test. | #1310 |
| B2 | P3 | A quote can be saved on a **Cancelled** line. Winners on a cancelled line are refused, so the quote can never be used. | `canvass_save_quote` on the cancelled "E2E TEST item 2" returned `200` with a quote id. | Refuse quotes on Cancelled and Cannot source lines in `canvass_save_quote`, with a plain message. | #1311 |
| B3 | P3 | A supplier's "valid until" date can be in the past (1999-01-01). | `canvass_add_supplier` with `valid_until: 1999-01-01` returned `200`. | Warn on the form when the date is already past (do not refuse: an old quote may be entered on purpose), and show "expired" on the grid. | #1311 |
| B4 | P3 | Someone without Purchasing who tries to pick a winner is told "A winner needs three suppliers…" instead of "not allowed". It is still refused, but the message hints the only thing missing is suppliers. | Jade's winner insert with two suppliers: `400 A winner needs three suppliers…`. After the note was added: `403 row-level security`. | Check the person first in the winner trigger, then the supplier count. | #1311 |

## C. Screens

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| C1 | P3 | At phone width (390) the request window's items grid is 1,024 px wide. The Status pill, P0 and actions sit off screen and are reached only by scrolling sideways inside the panel. | `ayla-pr-390.png`: only name and quantity show. The pill box was at x = 516 on a 390 screen; the grid's scroller is 1,024 wide in 350. | At phone width show each item as a short card or one-line liner with the Status pill under the name, as the other record screens do. | #1312 |
| C2 | P3 | A **Direct** request shows a "From the S0 · 0 — The S0 has no products yet" section, but a Direct request has no S0. | Request window for PR_0188 (Direct), desktop and phone. | Hide the "From the S0" section on Direct requests. | #1312 |

---

## What held up

- Opening a request: blank title, 121 characters, no items, 51 items, a blank product, quantity 0 or below are all refused with clear messages. The form keeps Send off for a blank title or a quantity of 0, −1 or empty.
- An outsider (Dani) sees nothing of a request: the list, items and chat come back empty, and posting, adding items, taking and deleting are refused.
- A Requester (Jade) cannot take her own request, name a Buyer, add a member or move a status. Writing the item or request row straight to the table changes nothing (`200 []`).
- Take: only Purchasing; a second taker is refused with the first Buyer's name. The Buyer must have Purchasing access.
- Status path: skipping steps, a made-up status and Purchased without a P0 are refused. Bulk changes need 1 to 100 lines and a reason.
- Delete needs a reason; a second delete says "That request no longer exists." Restore and the Deleted list are Purchasing and Super Admin only. A deleted request disappears from the Requester's list.
- Canvass: only Purchasing may add suppliers, quotes, notes or winners; Jade and Dani cannot read any supplier or quote money. A blank supplier name, a bad currency, a rate on a PHP supplier, a negative rate and a negative price are refused. A winner needs three suppliers or a note, and a reason.
- The Purchase Requests list fits a phone with no sideways page scroll. People without Purchasing are sent home from the Purchasing Dashboard.

## Watch list

- **One line vs. many lines on Cancel.** Cancelling one line takes no reason (`Cancelled takes no details`), but cancelling several needs one ("give a reason"). It may be on purpose; Sean to say whether a single Cancel should ask for a reason too. Not filed.
- Raw database messages also come back for a blank supplier name and a bad currency through the API (`23502`, `23514`). The form checks these first, so a user does not see them today.
- The first cold load of the Purchasing Dashboard (see Environment notes).

## Decisions made for this spec

- The "valid until" date warns, it does not refuse (B3).
- A5 and A1 go in one ticket because both are small changes to the request RPCs.
- The single-line Cancel reason (watch list) is left out until Sean decides.
