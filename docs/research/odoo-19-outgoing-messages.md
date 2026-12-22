# What Odoo 19 can send us when something changes

Research for [#1819](https://github.com/seansoriano13/t3ckgroup-erp/issues/1819), part of the map [#1818](https://github.com/seansoriano13/t3ckgroup-erp/issues/1818). Written 2026-12-22.

**How this was checked.** Read from Odoo's own 19.0 source (commit `f45e4004`, 2026-12-21) and its 19.0 docs (commit `a91a04d7`, 2026-12-21). Nothing was tried on a live Odoo. One thing was replayed on a laptop: the exact send call Odoo makes, against a small local test server. Where a point comes only from reading the code, or could not be confirmed, it says so.

**Words used here.** A "rule" is an Odoo Automation Rule. A "message" is one "Send Webhook Notification", which is one web request from Odoo to an address we choose.

## Short answer

- **Yes, Odoo can tell us about every change on our list**, with rules set up on screen and no custom module. To-Dos, internal notes and order lines need rules on their own record type, not on the S0 or P0.
- **Treat a message as a knock on the door, not as the facts.** It carries plain fields and ids only. It is put together in the middle of the save, so its figures may not be final. The ERP should take the id and read the record back from Odoo.
- **It is sent once and never again.** There is no retry and no queue. If we are down, that change is lost unless a regular catch-up read finds it.
- **The person saving never sees our errors, but does wait for us.** Odoo waits up to 1 second to connect and 1 second for our answer, for each message, one after another. We must answer at once and do the work afterwards.
- **There is no signature and no box for a header.** Proof is a secret in the address. Reading the record back from Odoo is the real check.

## 1. Which changes can start a message

### The triggers that exist

The full list in the code ([base_automation.py L173-L198][ba-triggers]): Stage is set to, User is set, Tag is added, State is set to, Priority is set to, On archived, On unarchived, On create, On create and edit, On update (old, replaced by "On create and edit"), On deletion, On UI change, Based on date field, After creation, After last update, On incoming message, On outgoing message, On webhook.

"On UI change" cannot send a message; it only runs code ([L314-L318][ba-uichange]). Every other trigger can.

"State is set to" and "On create and edit" also notice values Odoo works out itself, not only values a person types, as long as the field is stored ([L918-L957][ba-compute]). This matters because a receipt's status is one of those.

### Each change on our list

| Change | Rule on | Trigger | Works? |
| --- | --- | --- | --- |
| RFQ confirmed | Purchase Order | State is set to: Purchase Order | Yes ([code][po-approve]). If the order needs approval first, it goes to "To Approve" and only later to "Purchase Order" ([code][po-confirm]). |
| P0 cancelled | Purchase Order | State is set to: Cancelled | Yes ([code][po-cancel]). |
| Receipt validated in full | Transfer | State is set to: Done | Yes. The status is worked out from the item moves and stored ([code][pick-state]). |
| Receipt validated in part | Transfer | State is set to: Done | Yes, the same trigger. The part received becomes Done, and a new transfer is made for the rest, pointing back with `backorder_id` ([code][pick-backorder]). |
| Expected Arrival edited | Purchase Order | On create and edit, watching Expected Arrival | Partly. See the first note below. |
| P0 or S0 line added or removed | Purchase Order / Sales Order | On create and edit, watching Order Lines | Yes when done on the order's own form. See the second note below. |
| Bill posted | Journal Entry | State is set to: Posted, only where the type is Vendor Bill or Vendor Credit Note | Yes ([code][bill-post], [types][bill-types]). |
| Product's sales price edited | Product | On create and edit, watching Sales Price | Yes ([code][prod-price]). |
| Product's cost edited | Product Variant | On create and edit, watching Cost | It can start a message, but the cost cannot be inside it ([field limited to a group][prod-cost], [such fields are refused][ir-restricted]). |
| Vendor's price edited | Supplier Pricelist | On create and edit, watching Unit Price | Yes. It is a separate record type ([code][supplier-price]). |
| To-Do added to an S0 | Activity (`mail.activity`) | On create, only where the document model is `sale.order` | Yes, from reading the code. Not tried. |
| To-Do marked done / cancelled | Activity | On archived / On deletion | Yes. Done archives it ([code][act-done]); cancel deletes it ([code][act-cancel]). |
| Message to or from a customer on an S0 | Sales Order | On outgoing message / On incoming message | Yes, but internal notes and system messages are skipped ([L1018-L1027][ba-mail]). |
| Internal note on an S0 | Message (`mail.message`) | On create, only where the model is `sale.order` | Yes, from reading the code. Not tried. It also catches system messages, so filter by type. |

### Things to watch for

**Expected Arrival.** The date on the P0 is the earliest date of its lines ([code][po-planned]). If someone moves a line that is not the earliest, the P0's date stays the same and no message goes out. To catch every line, add a rule on Purchase Order Line. The cost: changing the date at the top of the P0 changes every line ([code][po-planned-onchange]), so that rule sends one message per line.

**Lines added or removed.** A rule watching Order Lines compares the list of line ids before and after ([compare][ba-check], [how lists are compared][orm-eq]).
- Adding or removing a line on the form is noticed. Editing a line that is already there is not, so also watch the order's total.
- Lines created directly, not through the order, may not be noticed this way. A rule on the line itself, "On create" and "On deletion", covers those.
- Deleting a whole order removes its lines inside the database ([P0 lines][pol-cascade], [S0 lines][sol-cascade], [how Odoo deletes][orm-unlink]). A rule on the lines stays silent, so use "On deletion" on the order.
- On a confirmed P0 or S0, product lines cannot be deleted ([P0][pol-nodelete], [S0][sol-nodelete]). For an S0, Odoo tells people to set the quantity to 0. So "removed" often really means "quantity became 0".

**Receipt Status on the P0 is not enough.** The P0 has a stored Receipt Status: pending, partial, full ([code][po-receipt]).
- A second part-receipt leaves it on "partial", so nothing is sent. Use the transfer's own Done instead.
- "Full" means no receipt is still open. It does not mean every piece arrived, because a receipt closed without a backorder also counts.

**To-Dos do not touch the S0.** That is why a rule on the S0 cannot see them: the S0's list of activities is looked up from the activity's side ([code][act-mixin]). A rule on Activity gets around this.

**Pick the fields to watch.** Odoo's docs warn that with no field selected, "the automated action may be executed multiple times per record" ([docs, L241-L243][doc-auto]). Only stored fields can be watched ([form, L112-L116][ba-form]).

## 2. What the message contains

All of it is in one function, `_run_action_webhook` ([ir_actions.py L1041-L1083][ir-webhook]). The docs say only that it is a `POST` "with the values of the selected Fields" ([docs, L602-L609][doc-auto]).

**Body.** JSON, one flat object. Three keys are always there, then `id` if any field is chosen, then the chosen fields:

```json
{
  "_action": "Send Webhook Notification(#9)",
  "_id": 1,
  "_model": "purchase.order",
  "date_planned": "2026-01-02 03:04:05",
  "id": 1,
  "note": false,
  "order_line": [3, 4],
  "partner_id": 7,
  "state": "purchase"
}
```

(Invented values.) Odoo's help text calls the third key `_name` ([L705-L708][ir-help]), but the code sends `_action`. Odoo's own test confirms `_action` ([test, L574-L612][ir-test]).

**Headers.** Odoo sets only `Content-Type: application/json` ([L1075][ir-post]). In the local replay, the library added `Host`, `User-Agent: python-requests/...`, `Accept`, `Accept-Encoding`, `Connection` and `Content-Length`. Nothing names the database or the rule.

**What is not in it.** No old value, no reason for the change, no list of changed fields, no message number and no time. If we want the time or the person, choose the record's own `write_date` and `write_uid` fields.

**Related records: ids only.**
- The field picker offers only fields of the record itself, not fields of linked records ([form, L456][ir-form]).
- A link to one record (the supplier, say) arrives as a bare number, or `false` when empty. A list (the lines) arrives as a list of numbers ([one][rel-one], [many][rel-many]).
- So a P0 message can say "lines 3 and 4", never what they are.
- Workaround, from reading the code and not tried: an "Execute Code" step writes the order and its lines as text into a custom text field, and the message sends that field. Reading the P0 back is simpler. The map already notes that one call returns a P0 with its lines and products.

**One message per record.** Odoo loops over the records and runs the action for each ([base_automation.py L812-L830][ba-loop]). Changing 50 products sends 50 messages, each with one id. There is no batch form. One save can also send several messages for the same record if several watched things change in separate steps.

**The content is built before the save finishes.** The fields are read when the rule runs ([L1058][ir-read]), but the message leaves only after the save is final ([L1067][ir-commit]). Later steps in the same save can still change the record.

**Group-limited fields are refused.** Any field Odoo limits to a user group cannot be included ([L784-L797][ir-restricted]).

**Avoid sending To-Do notes.** [ADR 0032](../adr/0032-retail-sync-rereads-missing-orders-and-touched-notes.md) found that notes can hold pasted screenshots worth megabytes. Send the id only.

## 3. Proof that it came from our Odoo

| Way | Possible? |
| --- | --- |
| Signature over the body | **No.** Nothing in the send code makes one. |
| A header we set | **Not on screen.** The headers are fixed in the code ([L1075][ir-post]). |
| A name and password inside the address | **Probably.** See below. |
| A secret in the address | **Yes.** The address is a free text box ([L703][ir-url]). |
| Known sender address (IP) | **Could not confirm.** No published list was found in the docs pages read. |
| Reading the record back from Odoo | **Yes, and it is the strongest.** |

**Name and password in the address.** With an address like `https://name:secret@host/path`, the `requests` library that Odoo uses turns the name and secret into an `Authorization: Basic ...` header ([requests 2.31.0, `prepare_auth`][req-auth]; [Odoo's pinned version][odoo-req]). The local replay confirmed that the header arrives. Odoo does not document this, so try it on the test copy first. It is a little better than a secret in the path, because addresses are written to logs more often than headers.

**Either way, the secret is visible inside Odoo.** The full address is written to the server log on every send ([L1060][ir-log]). It is also a tracked field, so changing it leaves the old and new address in the action's history ([mail, L22][mail-track]). Change the secret if that history is ever shared.

**What a secret does not do.** It does not prove the content is unchanged, and an old message can be sent again. If the ERP only takes the id and reads Odoo, a fake or repeated message costs one extra read and cannot put wrong facts in the ERP.

**Can the secret of an incoming Odoo webhook be used the other way? No.** Odoo's `/web/hook/<id>` address is only for calls going into Odoo ([controller][ba-hook]). Its secret is just that random id in the address ([L288-L294][ba-url]). Outgoing messages do not include it, and only the changed record's own fields can be chosen. We can copy the idea: make our own long random secret and put it in our address.

**On our side.** A Supabase function refuses callers without a Supabase login token by default. Supabase says to turn that check off for outside senders and check their proof inside the function ([Supabase docs][sb-auth]). Our scheduled jobs already work that way.

## 4. When we are slow, down, or answer with an error

**Order of events.** The person saves, Odoo makes the save final, Odoo sends the messages one by one, then the person's screen gets its answer ([commit runs the queue][db-commit]; [the commit comes before the reply][svc-commit]).

| What happens on our side | What Odoo does | What the person sees |
| --- | --- | --- |
| We answer quickly | Writes "succeeded" in its log | Nothing |
| We take over 1 second | Stops waiting and logs that it "may or may not have failed" | A pause of about 1 second |
| We cannot be reached | Gives up after about 1 second and logs it | A pause of about 1 second |
| We answer 400, 404 or 500 | Logs it | Nothing |

- **Time limit:** `timeout=1` ([L1075][ir-post]). In the library this means 1 second to connect and then 1 second for the first part of the answer ([requests docs][req-timeout]). So the worst case is normally about 2 seconds a message. The replay measured 1.01 seconds for a slow server and 1.01 seconds for a closed door.
- **It adds up.** Messages go one at a time ([queue][cb-run]). If a save sends 20 messages while we are down, the person could wait 20 to 40 seconds. This is worked out from the code, not measured in Odoo.
- **No retry.** Odoo's own comment calls it a "send and forget" strategy ([L1071-L1083][ir-forget]).
- **A timed-out message has usually still reached us.** In the replay, the slow server had the full message even though the sender gave up.
- **A cancelled save sends nothing.** The queue is emptied when a save is undone ([L570-L577][db-commit]). If Odoo repeats a save because two people clashed, the first try's messages are dropped too.
- **Rare false alarm.** If Odoo undoes only one step inside a larger save, the message for that step appears to stay queued ([L132-L140][db-savepoint], [L189-L193][db-clear]). This is from reading only. Reading the record back makes it harmless.

**When the person does see an error.** Mistakes in the rule itself stop the save, because they happen before it is final:
- the address is empty ([L1047-L1048][ir-webhook]);
- the action has a warning, such as a group-limited field ([L1198-L1199][ir-warn]);
- the action has "Allowed Groups" and the person is not in one, so leave that box empty ([L1233-L1236][ir-groups]).

**A way to avoid the wait.** The "After last update" trigger runs from a scheduled job, so nobody waits ([L1188-L1229][ba-cron]). The job runs at most once a minute ([L728-L743][ba-interval]), so news arrives a few minutes late. It works from the record's own last-changed date and does not cover deletions.

## 5. What an Odoo Online database may not do

- **No custom modules.** "Odoo Online is incompatible with custom modules or modules from the Odoo Apps Store" ([docs, L14-L16][doc-online]). The message format, headers, time limit and lack of retry cannot be changed.
- **"Execute Code" cannot make its own web request.** `import` is blocked ([safe_eval.py L76-L86][se-blacklist]). The code gets only a fixed set of names: records, dates, `log`, `b64encode` and a few others ([L140-L153][ir-ctx], [L1137-L1149][ir-ctx2]; [docs, L577-L592][doc-auto]). None of them is a web tool. `env` does reach Odoo's own features, and some of those may call the internet, but the docs give no way to send our own request from code. "Send Webhook Notification" is the supported way out.
- **"Execute Code" cannot make a normal signature either.** No hashing tool is in that list of names.
- **Odoo charges extra to maintain custom code** ([docs, L571-L575][doc-auto]). The on-screen rules above need none.
- **A test copy will not send messages until we set it up again.** Odoo's clean-up script for test copies replaces every webhook address with `neutralization - disable webhook` and turns off almost all scheduled jobs ([neutralize.sql L13-L33][neutralize]). The docs say copies made "for testing purposes" have external actions disabled, expire after 15 days, and are limited to five ([docs, L98-L106][doc-online]). So typing in the address again is a step in every test.
- **We may not be able to see failures.** They go to the server log only. The Odoo Online docs describe an admin activity log, not the server log, so whether we can read it is **not confirmed**. The ERP should notice silence by itself.
- **Not documented:** whether Odoo Online blocks some outside addresses or ports, limits how many messages may be sent, or sends from fixed addresses.

**Will an upgrade change this?** The send line is the same in the `saas-19.1` to `saas-19.4`, `20.0` and `master` branches: same header, same 1 second.

## What this points to

These are suggestions for the decision tickets, not decisions.

1. **Message in, id out, read back.** Save the record type and id, answer at once, then read the record from Odoo. Join repeats for the same id into one read, because Odoo allows about 5 calls a second.
2. **Answer well under 1 second.** Supabase can carry on working after it has answered ([background tasks][sb-bg]).
3. **Keep a catch-up read.** With no retry, live updates cannot fully replace the regular sync. They can make it run less often.
4. **Prefer few rules, on orders rather than lines.** Every message adds to someone's wait.
5. **To-Dos can be covered after all**, with a rule on Activity. The map lists this as an open worry for the Retail sync.
6. **Try these four on the test copy first:** the Activity and Message rules, the name-and-secret address, how many messages one P0 save sends, and how long the wait feels.

[ba-triggers]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L173-L198
[ba-uichange]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L314-L318
[ba-compute]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L918-L957
[ba-mail]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L1013-L1039
[ba-check]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L832-L849
[ba-loop]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L812-L830
[ba-url]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L288-L294
[ba-cron]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L1188-L1229
[ba-interval]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L728-L743
[ba-form]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/views/base_automation_views.xml#L112-L116
[ba-hook]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/controllers/main.py#L6-L18
[ir-webhook]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1041-L1083
[ir-help]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L704-L708
[ir-url]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L703
[ir-post]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1075
[ir-read]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1058
[ir-log]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1060
[ir-commit]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1067
[ir-forget]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1071-L1083
[ir-restricted]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L784-L797
[ir-warn]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1198-L1199
[ir-groups]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1233-L1236
[ir-ctx]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L140-L153
[ir-ctx2]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_actions.py#L1137-L1149
[ir-form]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/views/ir_actions_views.xml#L455-L456
[ir-test]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/tests/test_ir_actions.py#L574-L612
[mail-track]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/models/ir_actions_server.py#L22
[act-done]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/models/mail_activity.py#L595-L596
[act-cancel]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/models/mail_activity.py#L648-L651
[act-mixin]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/models/mail_activity_mixin.py#L49-L52
[po-approve]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L621-L625
[po-confirm]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L631-L645
[po-cancel]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L647-L655
[po-planned]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L226-L234
[po-planned-onchange]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L362-L365
[po-receipt]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase_stock/models/purchase_order.py#L68-L78
[pol-cascade]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order_line.py#L58
[pol-nodelete]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order_line.py#L343-L348
[sol-cascade]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/models/sale_order_line.py#L35-L38
[sol-nodelete]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/models/sale_order_line.py#L1489-L1510
[pick-state]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/stock/models/stock_picking.py#L815-L861
[pick-backorder]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/stock/models/stock_picking.py#L1619-L1645
[bill-post]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/account/models/account_move.py#L5818-L5821
[bill-types]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/account/models/account_move.py#L143-L149
[prod-price]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/product/models/product_template.py#L99-L104
[prod-cost]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/product/models/product_product.py#L72-L78
[supplier-price]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/product/models/product_supplierinfo.py#L30-L31
[orm-eq]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L6638-L6641
[orm-unlink]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L4249-L4255
[rel-one]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/fields_relational.py#L368-L380
[rel-many]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/fields_relational.py#L674-L675
[db-commit]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/sql_db.py#L560-L577
[db-savepoint]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/sql_db.py#L132-L140
[db-clear]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/sql_db.py#L189-L193
[cb-run]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/tools/misc.py#L1175-L1181
[svc-commit]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/service/model.py#L238-L241
[se-blacklist]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/tools/safe_eval.py#L76-L86
[neutralize]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/data/neutralize.sql#L13-L33
[odoo-req]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/requirements.txt#L87-L88
[doc-auto]: https://github.com/odoo/documentation/blob/a91a04d79b3bccbb06ad2fef4cd88a28bff477d1/content/applications/studio/automated_actions.rst?plain=1
[doc-online]: https://github.com/odoo/documentation/blob/a91a04d79b3bccbb06ad2fef4cd88a28bff477d1/content/administration/odoo_online.rst?plain=1
[req-auth]: https://github.com/psf/requests/blob/v2.31.0/requests/models.py#L589-L609
[req-timeout]: https://github.com/psf/requests/blob/v2.31.0/docs/user/advanced.rst#timeouts
[sb-auth]: https://github.com/supabase/supabase/blob/master/apps/docs/content/guides/functions/auth.mdx
[sb-bg]: https://supabase.com/docs/guides/functions/background-tasks
