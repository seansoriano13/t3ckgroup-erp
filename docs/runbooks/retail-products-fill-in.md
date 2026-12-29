# Fill in the products of old Retail orders (#1988)

New orders get their products by themselves. Orders stored before this change do
not: you start that once, a few orders at a time. It only reads Odoo.

Before you start, the migration `20270206110000_1988_retail_order_lines.sql` and
the `odoo-sor-sync` function must both be live on the project. Do staging first.

1. In the Supabase dashboard of the project, open **Project Settings, API keys**
   and copy the `service_role` key. Keep it out of chat, issues and files.
2. In a terminal, set these two values (the address has no slash at the end):

   ```bash
   read -r PROJECT_URL        # https://<project-ref>.supabase.co
   read -rs SERVICE_ROLE_KEY  # paste the key, then Enter
   ```

3. Fill in 10 orders, newest first:

   ```bash
   curl -sS -X POST "$PROJECT_URL/functions/v1/odoo-sor-sync?mode=lines-backfill&limit=10" \
     -H "Authorization: Bearer $SERVICE_ROLE_KEY"
   ```

4. Read the answer. `read` is how many orders were asked about, `withProducts`
   how many got products, `unknownToOdoo` how many Odoo did not return, `failed`
   how many could not be saved (they are asked about again the next day), and
   `remaining` how many are still to do.
5. Open the Retail page and check a few of those orders against Odoo.
6. Run step 3 again until `remaining` is `0`. You can raise `limit` (50 at most).
   Stop at any time; the next call carries on where you stopped. If Odoo answers
   with a rate limit error, wait a minute and run it again: nothing was lost.
7. `unset SERVICE_ROLE_KEY`.

An order that got no product shows "No product yet", and the normal sync asks
about it again the next day, at most 20 orders per run.

One change is not noticed: a product swapped for another at the same order total,
with the same state. The order keeps the products read before.
