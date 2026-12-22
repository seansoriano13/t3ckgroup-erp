# What Odoo 19 needs to let the ERP make drafts, and only drafts

Research for #1820 (map: #1818). Written 2026-12-22.

**How this was checked.** Everything below was read in Odoo's own 19.0 documentation and in the Odoo 19.0 source code at commit [`f45e40046f`][src] (21 December 2026). Nothing was run, and no live Odoo was touched. Points that must be tried on a test copy are marked **Try on the copy**, and the last section lists what could not be confirmed.

[src]: https://github.com/odoo/odoo/tree/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9

## Short answer

1. **Yes, an Odoo user can be limited to drafts, but not with a record rule alone.** A rule saying "only drafts" does not stop a user from turning a draft into a confirmed order, because Odoo checks the rule only *before* a change, never after.
2. **The clean way is a user who may read and create RFQs but not change them.** Confirming is a change, so Odoo refuses it. The price is that the ERP can never edit or cancel a draft it made. A person does that in Odoo.
3. **Odoo fills in less through the API than on the screen.** On an RFQ it leaves payment terms and fiscal position empty, and makes the API user the buyer. If no price is sent, it uses the supplier's price or the product's cost.
4. **A retry can be made safe.** Odoo can store the ERP's own ID for a draft as an "external ID", which the database keeps unique. The `load` method can then return the draft that already exists instead of making a second one.
5. **Keys last 90 days by default, not at most.** The limit is a number on the user's group, and an administrator can raise it. Only a user with Settings rights can make a key that never ends.
6. **The ERP can renew its own key without a gap,** once an administrator turns on one system setting.
7. **A test copy lasts 15 days.** Emails, scheduled jobs and outgoing webhooks are switched off in it.

## 1. Which fields are required, and what Odoo fills in

A call is `POST /json/2/purchase.order/create` with `{"vals_list": [{...}]}`, and it returns the new IDs ([`json2.py`, `web_json_2_rpc`][json2]). The order and all its lines go in one call. Each call is one transaction: if any line fails, nothing is saved ([External API, Transaction][api-doc]).

### Draft RFQ (`purchase.order`)

Odoo itself insists only on the supplier. Each normal line also needs a product, unit and expected arrival, and Odoo can work out the last two ([`purchase_order.py` fields][po-fields], [`purchase_order_line.py`, `_accountable_required_fields`][pol-required]).

| Field | If the ERP leaves it out | Send it? |
| --- | --- | --- |
| Supplier `partner_id` | Refused. | **Yes** |
| Product `product_id` on each line | Refused, unless the line is a note or section. | **Yes** |
| Quantity `product_qty` | The supplier's minimum quantity, or 1. | **Yes** |
| Unit `product_uom_id` | The product's unit, or the unit on the supplier's price list. | **Yes** |
| Price `price_unit` | The supplier's price, or **the product's cost** if there is none. | **Yes, always** |
| Discount `discount` | Stays empty. The discount on the supplier's price list is not picked up. | Yes, if there is one |
| Description `name` | The product's name and purchase description. | Optional |
| Taxes `tax_ids` | The product's purchase taxes, adjusted for the supplier's fiscal position. | No |
| Expected Arrival `date_planned` | Order date plus the supplier's lead time, or the order date if there is none. | Yes, **on each line** |
| Analytic distribution | Filled only if an analytic distribution model in Odoo matches. Otherwise empty, and the draft is still accepted. | Yes, if Finance needs it |
| Currency `currency_id` | The supplier's purchase currency, or the company's. | Yes, if the price was agreed in another currency |
| Deliver To `picking_type_id` | The first "receipts" operation of the company, which may be the wrong warehouse. | **Yes**, if there is more than one warehouse |
| Company `company_id` | The API user's default company. | **Yes**, if there is more than one company |
| Buyer `user_id` | **The API user**, not the supplier's usual buyer. | **Yes** |
| Payment terms `payment_term_id` | **Empty.** | **Yes** |
| Fiscal position `fiscal_position_id` | **Empty** on the order, though line taxes still use the supplier's. | **Yes** |

Why the last three differ from the screen: Odoo fills them in `onchange_partner_id`, which runs only when a person picks the supplier in a form. `create()` never calls it ([`onchange_partner_id`][po-onchange], [`create`][po-create]).

The missing line values come from [`_prepare_add_missing_fields`][pol-missing] and [`_compute_price_unit_and_date_planned_and_name`][pol-price]. "Deliver To" comes from [`_get_picking_type`][po-picktype] in the inventory add-on.

Three traps:

- **The Expected Arrival on the order does not reach the lines.** On the screen it does ([`onchange_date_planned`][po-planned]). Through the API, Odoo works the other way: the order takes the earliest line date.
- **A price sent through `create()` can change later.** If someone edits the quantity or the supplier in Odoo, and that supplier has a price list for the product, Odoo replaces the ERP's price. Odoo's developers describe this in [commit `6a76cfd6da`][price-commit] (30 September 2026). Sending the context value `import_file: true` marks the price as typed by hand, so it stays.
- **Dates are in UTC** for `create()`.

A draft with no analytic distribution can still get stuck later. The Confirm button on the screen checks the required analytic plans ([`purchase_views.xml`][po-view], [`_validate_distribution`][analytic]).

### Draft quotation (`sale.order`)

Odoo needs the customer, and a product on each line. It fills in the rest through the API as well, because these fields are worked out during `create()`: invoice and delivery address, price list, currency, payment terms, fiscal position, taxes, salesperson, warehouse and expiry date ([`sale_order.py` fields][so-fields], [`sale_stock`, `warehouse_id`][so-warehouse]). A price the ERP sends is kept. Lines from a quotation template are **not** added, because that also happens only on the screen ([`_onchange_sale_order_template_id`][so-template]).

**Watch out for online signing.** If "Online signature" is on, a customer with the quotation's link can sign it while it is still a draft, and signing confirms the order ([`_has_to_be_signed`][so-sign], [`portal_quote_accept`][so-portal]). To keep "a person confirms in Odoo" true, send `require_signature: false` and `require_payment: false`.

### New supplier contact (`res.partner`)

Only the name is required ([`_check_name`][partner-check]). Also send:

- `is_company: true`, because the default is a person.
- `supplier_rank: 1`, because the default is 0 and Odoo then does not count the contact as a supplier ([`partner.py` in Accounting][partner-rank]).
- `lang`, so Odoo does not have to work it out.

If Odoo's tax ID check is installed, a tax ID in the wrong format for its country is refused ([`base_vat`][base-vat]). A contact with the same tax ID is **not** refused. The form only shows a warning. The ERP must search first.

## 2. What making a draft sets off

- **A number is used straight away.** RFQs take the next `P` number and quotations the next `S` number at `create()` ([`purchase_order.py`][po-create], [`sale_order.py`][so-create]). Both use Odoo's standard numbering, which allows gaps, so a failed call can skip a number ([`ir_sequence.py`][seq]).
- **No email goes to the supplier or customer.** Receipt reminders go out only for confirmed orders ([`_get_orders_to_remind`][po-remind]).
- **The buyer or salesperson may get a notice.** If the ERP sends a `user_id` that is not the API user, that person gets "You have been assigned to…", by email or in Odoo depending on their own setting. The context value `mail_auto_subscribe_no_notify: true` stops it ([`mail_thread.py`][mail-notify]).
- **Followers.** The API user follows every draft it makes, and so does the `user_id` that was sent. `mail_create_nosubscribe: true` stops the first ([`mail_thread.py`, `create`][mail-create]).
- **A "created" line** is added to the record's history.
- **No scheduled activity** is made by standard Odoo.
- **Your own automation rules do run,** because they are attached to `create` and `write` themselves ([`base_automation.py`][automation]). So a webhook that tells the ERP about new RFQs will also fire for the ERP's own drafts.

After that, Odoo can change a draft by itself. If automatic reordering is used, it looks for an open draft for the same supplier, warehouse, currency and buyer, and **adds its own lines to it** ([`stock_rule.py`, `_make_po_get_domain`][stock-rule]). Staff can also merge RFQs, which cancels all but the oldest ([`action_merge`][po-merge]).

## 3. How to avoid making the same draft twice

The JSON-2 API has no "same request" key. If a call times out, the draft may exist or not, and a plain second `create()` makes a second one.

### Which field can hold our number

| Field | Unique? | Verdict |
| --- | --- | --- |
| Source Document `origin` | No | **Good for people to read, not for matching.** Purchasing already types the S0 or PR number there, one S0 can have several RFQs, and anyone can edit it. Merging RFQs joins the values with commas, and so does automatic reordering. |
| Vendor Reference `partner_ref` | No | **Do not use.** It is for the supplier's own number. It prints on the RFQ and is used to match supplier bills. |
| Customer Reference `client_order_ref` | No | **Do not use.** It is for the customer's number, and it prints on the quotation. |
| Contact Reference `ref` | No | Fine for people to read. |
| **External ID** (`ir.model.data`) | **Yes, by a database index** | **Use this for matching.** It is not on the form, and it is not copied when someone duplicates the draft. |

Sources: [`purchase_order.py`][po-fields], [bill matching][bill-match], [`action_merge`][po-merge], [`sale_order.py`][so-fields], [unique index on external IDs][imd-unique].

### The safe retry

`load` is the public method behind Odoo's file import. It takes field names and rows, and accepts an external ID in the `id` column ([`models.py`, `load`][orm-load]). With the context values `mode: "update"` and `noupdate: true`, the code does this ([`_load_records`][orm-loadrec]):

- **First call:** the ID is unknown, so Odoo makes the draft and stores the ID in the same transaction.
- **Any later call with the same ID:** Odoo finds the draft, **changes nothing**, and returns its ID. Edits made by staff are safe.
- **Two calls at the same moment:** only one is saved. The other waits, then fails with an error in `messages`, and its draft is undone. Trying again returns the first draft. This follows from the unique index together with the way Odoo opens its transactions ([`_build_update_xmlids_query`][imd-upsert], [`sql_db.py`][isolation], [PostgreSQL, `ExecCheckTupleVisible`][pg-visible]).

```http
POST /json/2/purchase.order/load

{
  "context": {"mode": "update", "noupdate": true, "import_file": true, "tz": "UTC"},
  "fields": ["id", "partner_id/.id", "origin", "order_line/product_id/.id", "order_line/product_qty", "order_line/price_unit"],
  "data": [
    ["erp_draft.<our id>", "<supplier id>", "<S0 or PR number>", "<product id>", "2", "10.0"],
    ["", "", "", "<product id>", "1", "5.0"]
  ]
}
```

Things to know about `load`:

- A refused row still answers **200 OK**, with `"ids": false` and the reason in `messages`. The ERP must read `messages`.
- It fits way A in section 4. Odoo saves the external ID with full rights, and a repeat call does not write to the draft, so the ERP's user does not need the right to change.
- Dates are read in the user's time zone, not UTC, unless `tz` is sent ([`_str_to_datetime`][load-date]).
- If someone deletes the draft, its external ID goes too, so a later retry would make it again. The ERP must stop retrying once it has an answer.
- The API documentation does not describe this use. It comes from the code. **Try on the copy.**

**The simpler way** is to search for the ERP's number, then create if nothing is found. Those are two calls, so two clicks at the same moment can still make two drafts, unless the ERP saves its own "making a draft" row first and allows only one at a time. That row is a good idea either way.

## 4. Can the user be blocked from confirming?

### Why a record rule alone fails

- **`write()` checks the rule once, before the change** ([`models.py`, `write`][orm-write]). A rule that says "status is draft" passes, because the order is still a draft at that moment. The change to "purchase order" is then saved, and nothing checks again.
- **`create()` checks the rule after saving** ([`models.py`, `_create`][orm-create]). So the same rule *does* stop someone from creating an order that is already confirmed. That matters, because the status can be sent through the API.

With some settings such a rule also makes the Confirm button fail, because Odoo writes to the order again after confirming it. That is luck, not protection: setting the status directly would still work.

Odoo's own groups do not help either. Purchase "User" and Sales "User" may both create, change and confirm ([purchase access list][po-acl], [sales access list][so-acl]). Access rights add up across groups, so the ERP's user must not be in those groups at all ([Security, Access Rights][sec-doc]).

### Ways that do work

| Way | What it is | What it means for us |
| --- | --- | --- |
| **A. Create but not change** (recommended) | A new group with read and create on RFQs and their lines, and **no** change or delete. Add create rules: the order's status is draft, and the line's order is a draft. | Confirm, approve, cancel and direct status changes are all refused, because each one is a change ([`button_confirm`][po-confirm], [`action_confirm`][so-confirm]). The same works for quotations. The ERP cannot correct its own draft: a person edits it, or cancels it and the ERP makes a new one. |
| **B. Two-step approval in Odoo** | The purchase setting "Purchase Order Approval" with a minimum of 0. | As long as the ERP's user is not a Purchase Administrator, it can reach only "To Approve", even when setting the status directly ([`_approval_allowed`][po-approval]). But **it applies to everyone in the company**: every order by someone who is not a Purchase Administrator then waits for one. It covers purchases only. |
| **C. An automation rule that refuses** | A rule on RFQs that raises an error when the ERP's user leaves an order in any status but draft. | It runs inside the same save, so the error undoes the change ([`base_automation.py`][automation]). The ERP could then edit its drafts. It is a small piece of code inside Odoo that someone must look after, and it can be switched off by mistake. |

Studio's approval rules are described for **buttons** ([Studio, Approval rules][studio-approval]). Studio's code is not public, so whether they also stop an API call is not known. Do not rely on them.

**Ways B and C also need a record rule** that limits changes to orders still in draft. This is the one job such a rule does well: it protects orders that are *already* confirmed. Without it, the ERP's user could edit or cancel them.

Notes:

- **The create rule on lines is needed in every way.** Without it, a user who can create lines could add one to an order that is already confirmed, and Odoo would then update the receipt ([`purchase_stock`, line `create`][pol-stock-create]).
- **For way A, the code suggests `create()` works without the right to change.** Odoo works out stored fields with full rights ([`fields.py`][compute-sudo]), and writes followers and history the same way. The notice to the buyer relies on the API user following the draft, so do not combine `mail_create_nosubscribe` with a notice. **Try on the copy.**
- **Way B's direct-status check is new.** It was added on 13 November 2026 ([commit `03aec07772`][approval-commit]). Check that our Odoo has it before relying on it.

### Contacts

Odoo's own group for this, "Contact / Creation", may create, change **and delete** every contact, and change bank accounts ([base access list][base-acl]). That is far more than the ERP needs. A custom group with only "create" on contacts is safer. It may be refused in some cases, because Odoo sometimes writes to a new contact again, for example for a person under a company or to tidy a tax ID ([`_fields_sync`][partner-sync]). **Try on the copy.**

## 5. How long a key lasts, and how it is renewed

### The real limit

The documentation says a key cannot last more than three months ([External API, API Keys][api-doc]). The code is more flexible ([`_check_expiration_date`][key-check]):

- **The limit is a number of days on the user's groups.** "Role / User" has 90 ([`base_groups.xml`][key-90]). If a user is in several groups, **the highest number wins**.
- **An administrator can set a higher number** on a group. The field is "API Keys maximum duration days", shown on the group form in developer mode ([`res_groups_views.xml`][key-view]). Put it on the ERP's own group. Changing it on "Role / User" would lengthen everyone's limit.
- **A user with Settings rights has no limit** and may pick "Persistent Key", which never ends ([`_selection_duration`][key-durations]). For anyone else, an end date is required.
- **The limit is checked only when the key is made.** Changing the group later does not shorten or lengthen existing keys.

Giving the ERP's user Settings rights just to get an endless key would undo section 4, because that user could then change its own access.

A key always belongs to the user who is logged in when it is made ([`_generate`][key-generate]). So the first key must be made while logged in as the ERP's user. Afterwards its password can be emptied, which Odoo recommends for bot users ([External API, Access Rights][api-doc]). A key cannot be limited to certain records: it can do whatever its user can.

### Renewing through the API

1. An administrator sets the system parameter `base.enable_programmatic_api_keys` to `True`, once. Without it, only users with Settings rights can renew this way. It applies to **every** user with a key, not only the ERP's.
2. With the old key, the ERP calls `res.users.apikeys/generate` with `key`, `scope: null`, `name` and `expiration_date`. The answer is the new key, shown only once.
3. The ERP saves the new key and tests it with one small read.
4. With the new key, it calls `res.users.apikeys/revoke` on the old one.

Both keys work between steps 2 and 4, so there is no gap ([`generate`][key-gen-api], [`revoke`][key-revoke], [External API, Key Rotation][api-doc]).

- The new key has the same limit, counted from the day it is made. Renewing monthly on a 90-day limit leaves two months to notice a failure.
- Each user may have 10 working keys before `generate` refuses, so step 4 must not be skipped.
- **If the key runs out first, the ERP cannot renew it.** A person must log in as the ERP's user and make a new one.
- The renewal job must be able to *save* the new key, so the key has to live somewhere the ERP can write to, not in a fixed setting.

## 6. A test copy of an Odoo Online database

**How:** sign in at odoo.com as the database administrator, open the database manager, then Manage → Duplicate, and give it a name. Leave "For testing purposes" on, which is the default ([Odoo Online, Duplicate][online-doc]).

**How long:** a copy **expires after 15 days**. There can be five per database, and Odoo Support can allow more. The documentation shows no way to make a copy through the API, so a person makes a new one each time.

**What is switched off** ([Neutralized database][neutral-doc], [base script][neutral-base], [mail script][neutral-mail]):

- outgoing and incoming email
- all scheduled jobs, except Odoo's own clean-up
- outgoing webhooks: their web address is overwritten
- payment providers, delivery carriers, bank sync, and Google and Microsoft calendar sync

**What still works, from the code:**

- The data is a full copy of the real data, so treat it as private.
- **API keys are not cleared** by any public script. The live keys may therefore also open the copy. Make a separate key in the copy and use only that one for tests.
- Automation rules still run, apart from webhooks. To test live updates, type the webhook address in again.
- Users, groups and rules made in the copy do not move to the real database. Write the steps down and repeat them.

## What this changes for the other tickets

- **#1826 (who owns a draft):** with way A, the draft belongs to people in Odoo from the moment it is made. The ERP can only read it afterwards. If the ERP must update drafts, way B or C is needed, and each has a cost.
- **#1826 (pressed twice, or the answer is lost):** solved by the external ID and `load`, if the test works.
- **#1827 (the ERP's user and key):** "three months at most" is only the default. The choice is a longer limit on the ERP's group, or automatic renewal. The two can be combined.
- **Live updates:** the ERP will be told about its own drafts, so it must recognise them.
- **Quotations:** a draft with online signing on can be confirmed by the customer, not by staff.

## What could not be confirmed

- **None of this was run.** Way A, the `load` retry and creating contacts without the right to change are the three to try first on a copy.
- **Which exact build our Odoo runs.** Odoo Online is updated by Odoo. The direct-status check (November 2026) and the kept import price (September 2026) are recent.
- **Enterprise-only code is not public.** Studio, or other paid apps, may add required fields, checks or steps to RFQs, quotations or contacts. Custom fields made required in our Odoo would do the same.
- **What Odoo Online switches off beyond the public scripts,** and whether it clears API keys in a copy.
- **Whether the API works in a copy.** It needs the Custom plan ([External API][api-doc]). The documentation does not say whether a copy keeps the plan.
- **Whether the ERP's user costs a paid seat.** Only internal users can make keys by hand ([`check_access_make_key`][key-make]), and the documentation gives no exception for bot users. Ask Odoo.
- **How long a call may run on Odoo Online** before it is cut off. No limit was found in the documentation.

[api-doc]: https://www.odoo.com/documentation/19.0/developer/reference/external_api.html
[sec-doc]: https://www.odoo.com/documentation/19.0/developer/reference/backend/security.html
[online-doc]: https://www.odoo.com/documentation/19.0/administration/odoo_online.html#duplicate
[neutral-doc]: https://www.odoo.com/documentation/19.0/administration/neutralized_database.html
[studio-approval]: https://www.odoo.com/documentation/19.0/applications/studio/approval_rules.html
[json2]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/rpc/controllers/json2.py#L57
[po-fields]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L77
[po-create]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L394
[po-onchange]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L451
[po-planned]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L363
[po-confirm]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L617-L663
[po-merge]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L841
[po-remind]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L1141
[po-approval]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order.py#L1258
[po-view]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/views/purchase_views.xml#L135
[po-acl]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/security/ir.model.access.csv
[pol-required]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order_line.py#L105
[pol-missing]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order_line.py#L675
[pol-price]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/purchase_order_line.py#L421
[po-picktype]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase_stock/models/purchase_order.py#L346
[pol-stock-create]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase_stock/models/purchase_order_line.py#L95
[stock-rule]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase_stock/models/stock_rule.py#L358
[bill-match]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/purchase/models/account_invoice.py#L387
[price-commit]: https://github.com/odoo/odoo/commit/6a76cfd6da
[approval-commit]: https://github.com/odoo/odoo/commit/03aec07772
[analytic]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/analytic/models/analytic_mixin.py#L220
[so-fields]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/models/sale_order.py#L85
[so-create]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/models/sale_order.py#L1010
[so-confirm]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/models/sale_order.py#L1181
[so-sign]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/models/sale_order.py#L1914
[so-portal]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/controllers/portal.py#L319
[so-acl]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale/security/ir.model.access.csv
[so-warehouse]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale_stock/models/sale_order.py#L27
[so-template]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/sale_management/models/sale_order.py#L85
[partner-check]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_partner.py#L326
[partner-sync]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_partner.py#L787
[partner-rank]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/account/models/partner.py#L610
[base-vat]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_vat/models/res_partner.py#L118
[base-acl]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/security/ir.model.access.csv#L75
[seq]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_sequence.py#L132
[mail-create]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/models/mail_thread.py#L316
[mail-notify]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/models/mail_thread.py#L4722
[automation]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/base_automation/models/base_automation.py#L851
[imd-unique]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_model.py#L2268
[imd-upsert]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_model.py#L2449
[isolation]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/sql_db.py#L373
[pg-visible]: https://github.com/postgres/postgres/blob/d480fe977e0a377e9bd0f19a818f3364b821ed0e/src/backend/executor/nodeModifyTable.c#L314
[orm-load]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L895
[orm-loadrec]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L5138
[load-date]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/ir_fields.py#L398
[orm-write]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L4395
[orm-create]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/models.py#L4968
[compute-sudo]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/orm/fields.py#L448
[key-check]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_users.py#L1600
[key-generate]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_users.py#L1614
[key-gen-api]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_users.py#L1660
[key-revoke]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_users.py#L1711
[key-durations]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_users.py#L1782
[key-make]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/models/res_users.py#L1838
[key-90]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/security/base_groups.xml#L45
[key-view]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/views/res_groups_views.xml#L96
[neutral-base]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/odoo/addons/base/data/neutralize.sql
[neutral-mail]: https://github.com/odoo/odoo/blob/f45e40046f1e9e43fb5b0f47f48d4941cf7408b9/addons/mail/data/neutralize.sql
