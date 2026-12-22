// Shared plumbing for the edge functions that talk to Odoo, over Odoo 19's
// JSON-2 API (POST /json/2/<model>/<method>). Credentials live only in function
// secrets; the browser never talks to Odoo directly.
//
// Required secrets (see `supabase secrets set`):
//   ODOO_URL       the address of our Odoo
//   ODOO_DB        the Odoo database name
//   ODOO_API_KEY   API key of a service/integration user. The key alone says who
//                  is calling, so there is no sign-in step and no login name.
//
// Note: the API key works for this API only. Odoo gates /web/session/authenticate
// to passwords (`interactive: true`), so there is no way to reach the
// `auth='user'` report routes with this key; see the portal access_token route
// used by odoo-quotation-link instead.

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

export const ODOO_URL = Deno.env.get("ODOO_URL");
export const ODOO_DB = Deno.env.get("ODOO_DB");
export const ODOO_API_KEY = Deno.env.get("ODOO_API_KEY");

export const SALES_REFERENCE_PATTERN = /^S\d+$/;

export function isConfigured() {
  return !!(ODOO_URL && ODOO_DB && ODOO_API_KEY);
}

// True only on the local Supabase stack, where the functions see SUPABASE_URL as
// http://kong:8000 (or 127.0.0.1). Production and staging use https://*.supabase.co,
// so this is never true there.
export function isLocalStack() {
  return /\/\/(kong|127\.0\.0\.1|localhost)(:|\/|$)/.test(Deno.env.get("SUPABASE_URL") ?? "");
}

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Odoo.com throttles bursts with an HTML "Rate limit exceeded" page (HTTP 429)
// rather than a JSON error, so `res.json()` alone surfaces as the unreadable
// "Unexpected token '<'". Retry those with a short backoff, and fail with a
// readable message if the reply still is not JSON. A 429 was never run by Odoo,
// so sending it again is safe for a write too.
const ODOO_MAX_ATTEMPTS = 5;

// Retries since this function started, and the time spent waiting before them
// (#1266: is a slow OPEX read Odoo's rate limit?). One warm function can serve
// several requests at once, so a caller reads this before and after and takes
// the difference; requests running side by side can show in each other's count.
const retryStats = { retries: 0, waitMs: 0 };

export function odooRetryStats() {
  return { ...retryStats };
}

// Odoo methods that only read. Anything else counts as a write.
const ODOO_READ_METHODS = new Set([
  "search_read",
  "web_search_read",
  "formatted_read_group",
  "search_count",
  "read",
  "fields_get",
]);

// The local stack's Odoo login points at the LIVE Odoo (there is no test Odoo),
// so on the local stack every write is refused unless ODOO_ALLOW_LOCAL_WRITES
// is "true". Staging and prod are never affected.
export function assertOdooWriteAllowed(method) {
  if (ODOO_READ_METHODS.has(method)) return;
  if (!isLocalStack()) return;
  if (Deno.env.get("ODOO_ALLOW_LOCAL_WRITES") === "true") return;
  throw new Error(
    `Odoo write "${method}" refused on the local stack because it would change the live Odoo. Set ODOO_ALLOW_LOCAL_WRITES=true in supabase/functions/.env and restart pnpm local:start to allow it.`,
  );
}

/**
 * Calls one Odoo method. `params` are the method's own arguments by name, plus
 * `ids` for the records it works on and `context` when needed: JSON-2 takes no
 * positional arguments. Each call is one Odoo transaction.
 *
 * Odoo lets through about 5 calls a second and queues the rest, so join reads
 * into one call (readTree) instead of sending several at once.
 */
export async function callOdoo(model: string, method: string, params: Record<string, unknown> = {}) {
  assertOdooWriteAllowed(method);
  const base = (ODOO_URL || "").replace(/\/+$/, "");
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${base}/json/2/${model}/${method}`, {
      method: "POST",
      headers: {
        Authorization: `bearer ${ODOO_API_KEY}`,
        "X-Odoo-Database": ODOO_DB || "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params),
    });
    const text = await res.text();
    if (res.status === 429) {
      if (attempt >= ODOO_MAX_ATTEMPTS) {
        throw new Error("Odoo is rate-limiting requests — try again in a minute.");
      }
      const retryAfter = Number(res.headers.get("Retry-After"));
      const wait = retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** (attempt - 1);
      retryStats.retries += 1;
      retryStats.waitMs += wait;
      await new Promise((resolve) => setTimeout(resolve, wait));
      continue;
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Odoo returned a non-JSON reply (HTTP ${res.status}).`);
    }
    if (!res.ok) throw new Error(json?.message || `Odoo API error (HTTP ${res.status}).`);
    return json;
  }
}

/**
 * Reads records together with the records they link to, in one call. The
 * `specification` names the fields: `{ name: {}, partner_id: { fields: { name: {} } } }`.
 * A linked record comes back as an object with its `id` (false when empty), a
 * list of them as an array.
 *
 * `web_search_read` is what Odoo's own screens use, so a new Odoo version may
 * change it. Every nested read goes through here so there is one place to fix.
 */
export async function readTree(
  model: string,
  query: { domain: unknown[]; specification: Record<string, unknown>; order?: string; limit?: number },
// deno-lint-ignore no-explicit-any
): Promise<any[]> {
  const { records } = await callOdoo(model, "web_search_read", query);
  return records;
}

/** Specification of a linked record whose display name is all that is needed. */
export const NAMED = { fields: { display_name: {} } };

// deno-lint-ignore no-explicit-any
type Linked = any;

/** The id of a linked record read with readTree, or null. */
export const linkedId = (value: Linked): number | null => (value && Number.isInteger(value.id) ? value.id : null);

/** The display name of a linked record read with readTree, or "". */
export const linkedName = (value: Linked): string => (value ? String(value.display_name ?? "") : "");

/**
 * One order with its linked records, by its exact number. With `fuzzy`, falls back
 * to the same number written with other leading zeroes, since references get typed
 * without them: fine for finding a typed number, never for raising a record against it.
 */
export async function findOrderTree(
  model: string,
  ref: string,
  specification: Record<string, unknown>,
  { fuzzy = false } = {},
) {
  const [exact] = await readTree(model, { domain: [["name", "=", ref]], specification, limit: 1 });
  if (exact || !fuzzy) return exact ?? null;
  const near = await findByNumberWithoutZeroes(model, ref, ["id", "name"]);
  if (!near) return null;
  const [order] = await readTree(model, { domain: [["id", "=", near.id]], specification, limit: 1 });
  return order ?? null;
}

/**
 * Finds a quotation by its number (the "Sales Reference" SOR captures). Falls
 * back to a fuzzy match, since references are sometimes typed without their
 * leading zeroes.
 */
export async function findOrder(ref: string, fields = ["id", "name", "state"]) {
  const exact = await callOdoo("sale.order", "search_read", { domain: [["name", "=", ref]], fields, limit: 1 });
  if (exact.length) return exact[0];
  return findByNumberWithoutZeroes("sale.order", ref, fields);
}

/**
 * "S1234" and "S01234" are one order number: the same letters, then the same number once
 * leading zeroes are dropped. "S0123" is not "S01234", though a plain `ilike` matched it.
 */
export function isSameOrderNumber(name: unknown, ref: unknown): boolean {
  const split = (value: unknown) => /^([A-Z]+)0*(\d+)$/.exec(String(value ?? "").trim().toUpperCase());
  const a = split(name);
  const b = split(ref);
  return Boolean(a && b && a[1] === b[1] && a[2] === b[2]);
}

/** The `=ilike` pattern for the numbers a typed one may stand for: its letters, any zeroes, its digits. */
export function withoutZeroesPattern(ref: unknown): string | null {
  const parts = /^([A-Z]+)0*(\d+)$/.exec(String(ref ?? "").trim().toUpperCase());
  return parts ? `${parts[1]}%${parts[2]}` : null;
}

/** The order whose number is `ref` written with more or fewer leading zeroes, or null. */
async function findByNumberWithoutZeroes(model: string, ref: string, fields: string[]) {
  const pattern = withoutZeroesPattern(ref);
  if (!pattern) return null;
  const near = await callOdoo(model, "search_read", { domain: [["name", "=ilike", pattern]], fields, limit: 50 });
  return (near || []).find((order) => isSameOrderNumber(order?.name, ref)) || null;
}

export const ORDER_TOKEN_FIELDS = ["id", "name", "state", "access_token"];

/**
 * Returns the order's portal token, minting one when Odoo hasn't yet.
 * `access_token` is generated lazily — it stays empty until someone clicks
 * Share — and `_portal_ensure_token()` is private, so unreachable over RPC.
 *
 * Reads the value back rather than trusting the write: if `access_token` ever
 * became read-only, a silent no-op would hand out links that 403 for the
 * customer.
 */
export async function ensureAccessToken(order) {
  if (order.access_token) return order.access_token;

  await callOdoo("sale.order", "write", { ids: [order.id], vals: { access_token: crypto.randomUUID() } });

  const [confirmed] = await callOdoo("sale.order", "read", { ids: [order.id], fields: ["access_token"] });
  return confirmed?.access_token || null;
}

export const NO_TOKEN_MESSAGE =
  "has no share token and Odoo would not accept a new one. " +
  "Open the quotation in Odoo and click Share once, then try again.";

/** What customerFrom needs of an order's `partner_id`. */
export const CUSTOMER_SPEC = {
  fields: { name: {}, commercial_partner_id: { fields: { name: {} } } },
};

/**
 * Splits an order's customer into the two fields SOR keeps apart.
 *
 * An order carries only `partner_id`, which may be either an organisation or a
 * contact record beneath one; `commercial_partner_id` on the partner is the
 * organisation. Keeping the two apart is what stops the Company and the Contact
 * Person being mixed up.
 *
 * Both come from `name`, not the display name, because for a child contact the
 * display name is prefixed with its parent ("Makati City Government, Erika
 * Duenas"). Writing that into Contact Person would reintroduce the very
 * company-inside-the-contact-field shape being corrected.
 *
 * When the partner IS its own commercial partner the order has no named
 * contact, so `contact` comes back empty rather than repeating the company.
 */
export function customerFrom(partner: Linked) {
  if (!partner) return { company: "", company_id: null, contact: "" };
  const commercial = partner.commercial_partner_id;
  if (!commercial || commercial.id === partner.id) {
    return { company: partner.name || "", company_id: partner.id, contact: "" };
  }
  return { company: commercial.name || "", company_id: commercial.id, contact: partner.name || "" };
}

/**
 * Normalises and validates a Sales Reference, returning `null` when it isn't
 * one. Callers should reject before spending an Odoo round trip.
 */
export function normalizeReference(salesReference) {
  const ref = (salesReference || "").trim().toUpperCase();
  return SALES_REFERENCE_PATTERN.test(ref) ? ref : null;
}

/** The product fields stockFor needs, for a caller that reads them with its own records. */
export const STOCK_FIELDS = ["type", "is_storable", "free_qty", "qty_available", "virtual_available"];

const OPEN_MOVE_STATES = ["waiting", "confirmed", "assigned", "partially_available"];

/** Reads free/on-hand/forecast stock for a set of products (issue #202): 3 Odoo calls. */
export async function fetchProductStock(productIds: unknown[]) {
  const ids = (productIds || []).filter((id) => Number.isInteger(id));
  if (!ids.length) return { warehouses: [], products: {} };
  return stockFor(await callOdoo("product.product", "read", { ids, fields: STOCK_FIELDS }));
}

/**
 * The stock snapshot of products already read with STOCK_FIELDS: totals across
 * every warehouse, and the same three figures per warehouse.
 *
 * Odoo groups the stock and the open moves by warehouse itself, so this is two
 * calls however many warehouses hold the products. Before, it was one read per
 * warehouse with a context key that Odoo 19 ignores, which showed every
 * warehouse the total of all of them.
 *
 * Only warehouses that hold these products or have an open move for them are
 * listed. Returns `{ warehouses, products }` shaped to drop straight into
 * `sor_stock_snapshots.data`; see that migration's header comment.
 */
// deno-lint-ignore no-explicit-any
export async function stockFor(products: any[]) {
  const byId = new Map(products.map((p) => [p.id, p]));
  if (!byId.size) return { warehouses: [], products: {} };
  const ids = [...byId.keys()];

  const quants = await callOdoo("stock.quant", "formatted_read_group", {
    domain: [["product_id", "in", ids], ["location_id.warehouse_id", "!=", false]],
    groupby: ["product_id", "location_id.warehouse_id"],
    aggregates: ["quantity:sum", "reserved_quantity:sum"],
  });
  const moves = await callOdoo("stock.move", "formatted_read_group", {
    domain: [["product_id", "in", ids], ["state", "in", OPEN_MOVE_STATES]],
    groupby: [
      "product_id",
      "location_id.warehouse_id",
      "location_final_id",
      "location_final_id.warehouse_id",
      "location_dest_id.warehouse_id",
    ],
    aggregates: ["product_qty:sum"],
  });

  const names = new Map<number, string>();
  const cells = new Map<string, { onHand: number; reserved: number; incoming: number; outgoing: number }>();
  const cell = (productId: number, [warehouseId, name]: [number, string]) => {
    names.set(warehouseId, name);
    const key = `${productId}:${warehouseId}`;
    if (!cells.has(key)) cells.set(key, { onHand: 0, reserved: 0, incoming: 0, outgoing: 0 });
    return cells.get(key)!;
  };
  for (const q of quants) {
    const c = cell(q.product_id[0], q["location_id.warehouse_id"]);
    c.onHand += q["quantity:sum"] || 0;
    c.reserved += q["reserved_quantity:sum"] || 0;
  }
  for (const m of moves) {
    const from = m["location_id.warehouse_id"];
    // Odoo counts an open move by its final location when it has one.
    const to = m.location_final_id ? m["location_final_id.warehouse_id"] : m["location_dest_id.warehouse_id"];
    if ((from && from[0]) === (to && to[0])) continue; // stays in one warehouse
    if (from) cell(m.product_id[0], from).outgoing += m["product_qty:sum"] || 0;
    if (to) cell(m.product_id[0], to).incoming += m["product_qty:sum"] || 0;
  }

  // Sums of decimals: drop the float dust (0.30000000000000004).
  const tidy = (n: number) => Math.round(n * 1e6) / 1e6;
  const warehouses = [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.id - b.id);

  const result = {};
  for (const [id, p] of byId) {
    result[id] = {
      // "product" means stock-tracked to the app and the database. Odoo 18+
      // dropped that type: a tracked item is now "consu" with is_storable set.
      type: p.is_storable ? "product" : p.type || "product",
      free: Number(p.free_qty) || 0,
      onHand: Number(p.qty_available) || 0,
      forecast: Number(p.virtual_available) || 0,
      byWarehouse: Object.fromEntries(
        warehouses.map((w) => {
          const c = cells.get(`${id}:${w.id}`) ?? { onHand: 0, reserved: 0, incoming: 0, outgoing: 0 };
          return [w.id, {
            free: tidy(c.onHand - c.reserved),
            onHand: tidy(c.onHand),
            forecast: tidy(c.onHand + c.incoming - c.outgoing),
          }];
        }),
      ),
    };
  }
  return { warehouses, products: result };
}

// Odoo numbers a confirmed purchase.order P0####. Kept permissive on width,
// matching SALES_REFERENCE_PATTERN.
export const PO_NUMBER_PATTERN = /^P\d+$/;

/** A typed PO number as Odoo names it ("p01234 " -> "P01234"), or null if it isn't one. */
export function normalizePoNumber(value: unknown) {
  const ref = String(value ?? "").trim().toUpperCase();
  return PO_NUMBER_PATTERN.test(ref) ? ref : null;
}
