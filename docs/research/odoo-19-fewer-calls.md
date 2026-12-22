# Which Odoo reads can become one call

Research for #1821 (map #1818). Code read at `staging` on 2026-12-22. Timings taken on the live Odoo the same day, 12:37 to 13:06 Manila time, read-only.

**Short answer:** almost every read can become one call, and the facts stay the same. The three changes staff would feel most are the Retail sync (it slows everyone else's reads), opening an SOR, and attaching a P0.

## Ranked by time saved for staff

"Seconds" is Odoo's own answer time, added up over the calls of one request, sent one at a time. It leaves out the ERP's own work and any wait in Odoo's queue, so the real gain is larger when Odoo is busy. **M** = measured today. **E** = estimate.

| # | Screen action | Function | Calls today | Calls after | Seconds before | Seconds with #1817 alone (E) | Seconds after | Facts the same? |
|---|---|---|---|---|---|---|---|---|
| 1 | None. Runs by itself every 5 minutes and slows every other read | `odoo-sor-sync` | about 110 (E, from ADR 0032's 530 orders) | about 4 to 6 (E) | about 30 (ADR 0032) | about 30 | under 1 (E) | Not tested, see notes |
| 2 | Open an SOR that has an S0 | `odoo-sor-lookup` + `sor-sales-reference` re-check | 9 + warehouses, + 3. Usually 15, up to 32 | 3 | 1.5 + 0.6 (M) | about 1.2 | 0.3 (M) | Yes. Stock per warehouse differs because today's is wrong, see below |
| 3 | Attach a P0 to a Requested Item | `odoo-po-verify` | 11 to 12 (M), 16 at most | 1 | 1.6 (M) | about 0.6 | 0.1 (M) | Yes |
| 4 | Open, print, check or raise an IPAS | `odoo-po-ipas` | 5 to 10 (M), 11 at most | 1 | 1.0 (M) | about 0.6 | 0.1 (M) | Yes, in 13 of 13 checks |
| 5 | Download the quotation PDF (list of brochures) | `odoo-quotation-manifest` | 5 | 1 | 0.8 (M) | about 0.3 | 0.1 (M) | Yes |
| 6 | Open a Purchase Request with a P0; open the Attach P0 window | `odoo-po-sync`, `odoo-po-suggest` | 3 | 1 | 0.6 (M) | about 0.15 | 0.1 (M) | Yes |
| 7 | Register an SOR with an S0; change the S0 | `sor-sales-reference` | 6 (two requests of 3) | 2 | 1.2 (M, 2 × 0.6) | about 0.3 | 0.3 (M, 2 × 0.13) | Yes |
| 8 | Open an OPEX Report | `odoo-opex-report` | 9 warm, 10 on a very large S0 | 4 | 0.6 (M). About 1.8 in the app (#1266) | 0.6 | 0.5 (M). About 0.8 in the app (E) | Yes |
| 9 | Refresh stock on an SOR | `odoo-product-stock` | 6 + warehouses. Usually 9 | 3 | about 1.0 (E) | about 0.5 | 0.2 (E) | As in row 2 |
| 10 | Copy the quotation link; type in the supplier or product search; fill Odoo costs | `odoo-quotation-link`, `odoo-supplier-search`, `odoo-product-search`, `odoo-costing-costs` | 2 | 1 | about 0.55 (E) | about 0.07 | about 0.07 (E) | Same read, only the sign-in goes |
| 11 | No screen calls it today | `odoo-po-rollup` | 2 or 3 | 1 | 0.6 (M) | about 0.1 | 0.1 (M) | Yes |

Rows 3 and 4 share one reader (`_shared/odooIpasCopy.ts`), so one change fixes both.

#1817 (the move to the new API) removes the sign-in, and that alone gives rows 5 to 7, 9 and 10 most of their gain. After it, joining calls is mainly worth doing for rows 1 to 4 and 8.

## Three things that change the plan

### 1. The Retail sync slows everyone

The same tiny read was sent every 1.5 seconds around the moment the sync starts.

| Time | Usual answer | Slowest answer |
|---|---|---|
| 20 s before the five-minute mark | 0.09 s | 0.5 s |
| 10 s before | 0.06 s | 0.07 s |
| 0 to 10 s after | 0.5 s | 6.9 s |
| 10 to 20 s after | 1.9 s | 3.0 s |
| 20 to 30 s after | 1.9 s | 5.2 s |
| 30 to 40 s after | 1.0 s | 1.6 s |

The sync starts on every fifth minute (`20261002120000_retail_sync_cron_and_realtime.sql`). The slow-down starts and ends with it. This is timing evidence, not proof: the sync's own log was not read. It fits the slow OPEX reads of 5 to 9 seconds that #1266 could not explain.

### 2. Stock per warehouse is wrong on the live app

`fetchProductStock` tells Odoo which warehouse to look at with the setting `warehouse`. Odoo 17 read that name ([source](https://github.com/odoo/odoo/blob/17.0/addons/stock/models/product.py#L287)). Odoo 19 reads `warehouse_id` ([source](https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/stock/models/product.py#L386)) and ignores the old one without an error.

So every warehouse shows the total of all warehouses. Checked on 5 products in 6 warehouses: today's figure equalled the total in 30 of 30, and the real warehouse figure in 0 of 30. With `warehouse_id`, 0 of 30 equalled the total.

Only the "By warehouse" list under a product on the SOR's Products tab is wrong. The Available / Partial / Out of stock badge uses the total, which is right. This does not need to wait for the map: it is a one-word fix.

### 3. Odoo now refuses some bursts

#1266 saw no refusals. Today Odoo answered "too many requests" (HTTP 429) twice, both times while the IPAS read was sending its calls together. The second time it was the 13th call in 5 seconds. The reply did not say how long to wait. Our code waits half a second and tries again, so staff see a slower read, not an error.

## What makes the difference

- **Signing in is the slowest single call.** One sign-in took 0.47 s (median of 8). One small read took 0.07 s. #1817 removes the sign-in from 16 functions, so by itself it is worth about 0.5 s on each request, and about 1 s on attaching a P0, which signs in twice.
- **`web_search_read` follows links between records.** One call returns a P0 with its lines, products, taxes, analytic names, receipts, bills and supplier ([source](https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/web/models/models.py#L66)). The answers are about the same size as today's, except the brochure list, which is up to twice as big.
- **`formatted_read_group` can group by a linked record's field**, such as the warehouse of a stock location ([source](https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L2037)). That replaces one read per warehouse.
- **A caution:** `web_search_read` is what Odoo's own web screens use. A new Odoo version may change it, and the upgrade to 19 already changed names on us quietly. Keep it in one shared helper with tests, not in each function.

## Notes per function

### `odoo-sor-sync` (Retail, every 5 minutes and nightly)

- Calls: 1 sign-in + 1 per 200 orders in the 30-day window + 2 for every 10 orders whose notes are read. The nightly run adds 2 per 500 stored orders.
- Nearly all the calls re-read the notes of Missing and Suspect orders that did not change. The orders in the window need only a few calls.
- **After:** ask Odoo once for the ids of To-Dos written since the last run and once for messages, then read notes for those orders only. That question took 0.2 to 0.3 s for the two calls and returned ids, not notes (M).
- The nightly run already asks this way. ADR 0032 put it off for the 5-minute run because it needs a stored "last run" time. One stored time for the whole sync is enough; it does not need one per order.
- Keep reading notes ten orders at a time. They can hold large pictures, and bigger batches ran out of memory before (ADR 0032).
- Facts: not compared, because that needs the ERP's stored orders and this research did not touch the database. The nightly full run stays as the safety net.

### `odoo-sor-lookup` (SOR open, registration's Fetch Items, start a standalone S0 Evaluation)

- Calls: sign-in, order, lines, customer (+1 when the customer is a contact under a company), then stock: warehouses, totals, stock on hand, open moves, locations, and one read per warehouse. That is 9 + warehouses, or 10 + warehouses.
- Over the latest 300 S0s the median is 3 warehouses, 9 in 10 have 7 or fewer, and the most is 19 (M).
- **After:** 3 calls. One for the order, lines, customer and stock totals; one for stock on hand per warehouse; one for open moves per warehouse. The two grouped reads matched Odoo's own warehouse figures in 30 of 30 checks.
- Count a move that is still open by its final location when it has one, as Odoo does ([source](https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/stock/models/product.py#L453)).
- Starting a standalone S0 Evaluation asks for stock and never uses it.

### `sor-sales-reference` (re-check on SOR open, register, change the S0)

- Calls: sign-in, order, lines. One more when the number was typed with other zeroes.
- **After:** 1 call for the order with its lines.
- The re-check on opening can go: the lookup that runs at the same moment already learns whether Odoo has the S0, so the server can record it there. The re-check also reads the lines and does not use them.
- Registering asks twice (check, then save), and so does changing the S0 (preview, then save). The second ask is a real guard, so keep both, at 1 call each.

### `odoo-po-verify` (attach, attach to many, correct, retry the IPAS)

- Attach: sign-in, find the P0, read it again, read its lines, then the whole IPAS copy below with a second sign-in and a second find.
- Attach to many: the same count however many items, because Odoo is read once for the batch.
- Correct a P0: 2 calls, 1 after. Retry the IPAS: the IPAS copy only.
- **After:** 1 call that returns what both steps need.

### `odoo-po-ipas` (IPAS open, print, last approval, New IPAS)

- Calls: sign-in, P0, lines, taxes, analytic names, products, brand labels, receipts, bills, supplier, and the supplier's company. Empty ones are skipped, so 5 to 11.
- **After:** 1 call. Brand labels need one more call, once per warm function, because Odoo returns the brand's code and not its label.
- Analytic names come through the field `distribution_analytic_account_ids` ([source](https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/analytic/models/analytic_mixin.py#L26)).
- New IPAS reads the P0 twice (Check, then Raise): up to 22 calls today, 2 after.
- 13 checks, on P0s of 0 to 81 lines: draft, cancelled, foreign currency, section rows, supplier contacts, and cancelled bills.

### `odoo-opex-report` (open a report, or rest the pointer on a list row)

- Calls when warm: S0, P0s by Source Document, project tags, tagged lines, lines on those P0s, expenses, P0s, tag names, bills. One more with hand-added P0s, one more per 200 lines on bills. A cold start adds 3.
- **After:** 4 calls: the S0, its project tags, all P0 lines with their P0, tag names and bill lines, and the expenses.
- Odoo's own work barely drops (0.6 to 0.5 s). The gain is 5 fewer places in the queue, at about 0.2 s each (#1266).
- `checkP0` (add a P0 by hand) is 1 call when warm. Nothing to gain.

### `odoo-po-sync` and `odoo-po-suggest`

- Calls: sign-in, P0s, lines. **After:** 1. The same on a list of about 70 P0s.

### `odoo-quotation-manifest` and `odoo-quotation-file` (quotation PDF)

- Manifest: sign-in, order, lines, product templates, documents. **After:** 1. Checked on 8 and 147 lines.
- File: sign-in, order, then the PDF itself. **After:** 1 and the PDF. Odoo building the PDF is most of the wait, and fewer calls do not change that.
- A quotation with no share token yet needs 2 more calls, one of them a write.

### `odoo-quotation-link`, `odoo-supplier-search`, `odoo-product-search`, `odoo-costing-costs`

- Calls: sign-in and one read. #1817 alone brings them to 1. Nothing else to merge.
- The quotation link needs 2 more calls when there is no share token yet.

### `odoo-product-stock`

- The stock part of the SOR lookup, with its own sign-in: 6 + warehouses. **After:** 3.

### `odoo-po-rollup`

- Calls: sign-in, P0s by Source Document, P0s by number. **After:** 1, with "either one matches".
- No screen reaches it. `getCostSummary` in `projectEvaluationService.js` is the only way in, and nothing calls that. Remove it or decide where it belongs before spending time on it.

### `odoo-document-admin`

- Used by a script with an admin token, not by a screen. 2 to 6 calls. #1817 already covers its one old method.

## Facts the ERP already stores

| Screen | Already stored | So on opening |
|---|---|---|
| Purchase Request | Each line's P0 state, ordered, received and Expected Arrival | Can show at once. Odoo is only needed for freshness |
| IPAS | The whole Odoo copy and when it was fetched | Same. The page already shows it first |
| OPEX Report | The last read, saved as a snapshot | Same. The list already uses it |
| SOR | Product lines with Odoo's line id, stock with its time, whether Odoo has the S0 | Same. The separate re-check can go |
| S0 Evaluation | The Odoo price and cost of each product | Already asks only when one is blank |
| Retail | Every order | The screen never asks Odoo |
| Quotation link, brochure list, supplier and product search | Nothing | Still needs Odoo |

## How this was measured

- The "before" side ran the functions' own shared code, unchanged. The "after" side was written for this test and is not in the repo.
- Both sides ran one after the other on the same record, 2 to 3 times each, with the order swapped every round. Answers were compared by hash in memory.
- Only read methods were allowed, and the script stopped at the first "too many requests".
- From an office computer, not from the edge functions, so expect small differences in the app.
- Calls that the app sends together were sent one at a time here, because the first tries were refused. One P0 was timed the way the app does it: 3.9 s and 1.2 s before, 1.0 s and 0.1 s after.
- Odoo can still stall for reasons of its own: one brochure list took 27 s, and the one-call version beside it took 4.9 s. Medians are used for this reason.

## Built

#1828 took every row above, in one go with #1817. The built code was compared with the code it replaces on the live Odoo, read-only: IPAS (13 P0s), SOR (9 S0s), attach (4), OPEX (5), P0 list (3) and brochure list (3) all gave the same facts. The new per-warehouse stock was compared with Odoo's own answer for 15 products in 12 warehouses: 180 of 180 match.

For the Retail sync no "last run" time is stored: the 5-minute run looks back 30 minutes, and the nightly run covers anything older (ADR 0032, amendment).
