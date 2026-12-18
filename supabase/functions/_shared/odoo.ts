// Shared Odoo JSON-RPC plumbing for the edge functions that talk to
// t3ckgrouponline.odoo.com. Credentials live only in function secrets — the
// browser never talks to Odoo directly.
//
// Required secrets (see `supabase secrets set`):
//   ODOO_URL       e.g. https://t3ckgrouponline.odoo.com
//   ODOO_DB        the Odoo database name
//   ODOO_USERNAME  login of a service/integration user
//   ODOO_API_KEY   API key for that user (Settings > Users > Account Security)
//
// Note: the API key authenticates RPC only. Odoo gates /web/session/authenticate
// to passwords (`interactive: true`), so there is no way to reach the
// `auth='user'` report routes with this key — see the portal access_token route
// used by odoo-quotation-link instead.

import { onceUntilFailure } from "./onceUntilFailure.ts";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

export const ODOO_URL = Deno.env.get("ODOO_URL");
export const ODOO_DB = Deno.env.get("ODOO_DB");
export const ODOO_USERNAME = Deno.env.get("ODOO_USERNAME");
export const ODOO_API_KEY = Deno.env.get("ODOO_API_KEY");

export const SALES_REFERENCE_PATTERN = /^S\d+$/;

export function isConfigured() {
  return !!(ODOO_URL && ODOO_DB && ODOO_USERNAME && ODOO_API_KEY);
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

// Warehouse reads in flight at once in fetchProductStock.
const WAREHOUSE_READ_CONCURRENCY = 5;

// Odoo.com throttles bursts with an HTML "Rate limit exceeded" page (HTTP 429)
// rather than a JSON-RPC error, so `res.json()` alone surfaces as the
// unreadable "Unexpected token '<'". Retry those with a short backoff, and
// fail with a readable message if the reply still is not JSON.
const ODOO_MAX_ATTEMPTS = 5;

// Retries since this function started, and the time spent waiting before them
// (#1266: is a slow OPEX read Odoo's rate limit?). One warm function can serve
// several requests at once, so a caller reads this before and after and takes
// the difference; requests running side by side can show in each other's count.
const retryStats = { retries: 0, waitMs: 0 };

export function odooRetryStats() {
  return { ...retryStats };
}

export async function odooCall(service, method, args) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${ODOO_URL}/jsonrpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "call",
        params: { service, method, args },
        id: Date.now(),
      }),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      if (res.status === 429 && attempt < ODOO_MAX_ATTEMPTS) {
        const retryAfter = Number(res.headers.get("Retry-After"));
        const wait = retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** (attempt - 1);
        retryStats.retries += 1;
        retryStats.waitMs += wait;
        await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }
      throw new Error(
        res.status === 429
          ? "Odoo is rate-limiting requests — try again in a minute."
          : `Odoo returned a non-JSON reply (HTTP ${res.status}).`,
      );
    }
    if (json.error) {
      const message =
        json.error.data?.message || json.error.message || "Odoo API error.";
      throw new Error(message);
    }
    return json.result;
  }
}

export async function authenticate() {
  const uid = await odooCall("common", "authenticate", [
    ODOO_DB,
    ODOO_USERNAME,
    ODOO_API_KEY,
    {},
  ]);
  if (!uid) {
    throw new Error(
      "Odoo authentication failed — check ODOO_USERNAME/ODOO_API_KEY.",
    );
  }
  return uid;
}

/**
 * Same as authenticate(), but signs in once per warm function and reuses the
 * Odoo user id after that (#1266: the sign-in cost about 0.46 s per read).
 * A failed sign-in is not remembered. A changed ODOO_API_KEY means a redeploy,
 * which starts a fresh function and signs in again.
 */
export const authenticateOnce = onceUntilFailure(authenticate);

// Odoo methods that only read. Anything else counts as a write.
const ODOO_READ_METHODS = new Set([
  "search",
  "search_read",
  "search_count",
  "read",
  "read_group",
  "name_search",
  "name_get",
  "fields_get",
  "check_access_rights",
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

export function executeKw(uid, model, method, args, kwargs = {}) {
  assertOdooWriteAllowed(method);
  return odooCall("object", "execute_kw", [
    ODOO_DB,
    uid,
    ODOO_API_KEY,
    model,
    method,
    args,
    kwargs,
  ]);
}

/**
 * Finds a quotation by its number (the "Sales Reference" SOR captures). Falls
 * back to a fuzzy match, since references are sometimes typed without their
 * leading zeroes.
 */
export async function findOrder(
  uid,
  ref,
  fields = ["id", "name", "state", "partner_id"],
) {
  const exact = await executeKw(
    uid,
    "sale.order",
    "search_read",
    [[["name", "=", ref]], fields],
    { limit: 1 },
  );
  if (exact.length) return exact[0];
  return findByNumberWithoutZeroes(uid, "sale.order", ref, fields);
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
async function findByNumberWithoutZeroes(uid, model, ref, fields) {
  const pattern = withoutZeroesPattern(ref);
  if (!pattern) return null;
  const near = await executeKw(uid, model, "search_read", [[["name", "=ilike", pattern]], fields], { limit: 50 });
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
export async function ensureAccessToken(uid, order) {
  if (order.access_token) return order.access_token;

  const token = crypto.randomUUID();
  await executeKw(uid, "sale.order", "write", [
    [order.id],
    { access_token: token },
  ]);

  const [confirmed] = await executeKw(
    uid,
    "sale.order",
    "read",
    [[order.id], ["access_token"]],
  );
  return confirmed?.access_token || null;
}

export const NO_TOKEN_MESSAGE =
  "has no share token and Odoo would not accept a new one. " +
  "Open the quotation in Odoo and click Share once, then try again.";

/**
 * Splits an order's customer into the two fields SOR keeps apart.
 *
 * `sale.order` carries only `partner_id`, which may be either an organisation
 * or a contact record beneath one — `commercial_partner_id` is a field on
 * `res.partner`, NOT on the order, so the company has to be reached by
 * reading the partner. Keeping the two apart is the whole point of this
 * lookup: it is what stops the Company and the Contact Person being mixed up.
 *
 * The contact's name comes from `res.partner.name` rather than from the
 * `partner_id` pair, because that pair carries Odoo's *display* name, which
 * for a child contact is prefixed with its parent ("Makati City Government,
 * Erika Duenas"). Writing that into Contact Person would reintroduce the very
 * company-inside-the-contact-field shape being corrected.
 *
 * When the partner IS its own commercial partner the order has no named
 * contact, so `contact` comes back empty rather than repeating the company.
 */
export async function fetchCustomer(uid, order) {
  const partner = order?.partner_id || null;
  const empty = { company: "", company_id: null, contact: "" };
  if (!partner) return empty;

  const [record] = await executeKw(uid, "res.partner", "read", [
    [partner[0]],
    ["name", "commercial_partner_id"],
  ]);
  if (!record) return empty;

  const commercial = record.commercial_partner_id || null;
  const isOwnCompany = !commercial || commercial[0] === partner[0];

  if (isOwnCompany) {
    return { company: record.name || "", company_id: partner[0], contact: "" };
  }

  // The commercial partner is a company, so it has no parent to prefix its
  // display name — but read `name` anyway rather than trusting the pair's
  // second element, which is a display name by definition.
  const [company] = await executeKw(uid, "res.partner", "read", [
    [commercial[0]],
    ["name"],
  ]);

  return {
    company: company?.name || commercial[1] || "",
    company_id: commercial[0],
    contact: record.name || "",
  };
}

/**
 * Normalises and validates a Sales Reference, returning `null` when it isn't
 * one. Callers should reject before spending an Odoo round trip.
 */
export function normalizeReference(salesReference) {
  const ref = (salesReference || "").trim().toUpperCase();
  return SALES_REFERENCE_PATTERN.test(ref) ? ref : null;
}

/**
 * Reads free/on-hand/forecast stock for a set of products, both totalled
 * across every warehouse and broken down per warehouse (issue #202).
 *
 * `product.product` already returns `free_qty`/`qty_available`/
 * `virtual_available` scoped to whatever `warehouse` sits in the read
 * context, so the per-warehouse breakdown is that same `read` repeated per
 * warehouse. This instance has dozens of warehouses but only a handful ever
 * hold or expect stock, and one read each is what tripped Odoo's rate limit,
 * so only warehouses that hold quants or have open moves for these products
 * are read; every other one is all zeros and is left out of the snapshot.
 *
 * Returns `{ warehouses, products }` shaped to drop straight into
 * `sor_stock_snapshots.data` — see that migration's header comment.
 */
export async function fetchProductStock(uid, productIds) {
  const ids = (productIds || []).filter((id) => Number.isInteger(id));
  if (!ids.length) return { warehouses: [], products: {} };

  const fields = ["type", "free_qty", "qty_available", "virtual_available"];

  const [allWarehouses, totals, quants, moves] = await Promise.all([
    executeKw(uid, "stock.warehouse", "search_read", [[], ["id", "name"]]),
    executeKw(uid, "product.product", "read", [ids, [...fields, "is_storable"]]),
    executeKw(uid, "stock.quant", "search_read", [
      [["product_id", "in", ids], ["location_id.usage", "=", "internal"]],
      ["location_id"],
    ]),
    executeKw(uid, "stock.move", "search_read", [
      [
        ["product_id", "in", ids],
        ["state", "in", ["waiting", "confirmed", "assigned", "partially_available"]],
      ],
      ["location_id", "location_dest_id"],
    ]),
  ]);

  const locationIds = new Set();
  for (const q of quants) locationIds.add(q.location_id[0]);
  for (const m of moves) {
    locationIds.add(m.location_id[0]);
    locationIds.add(m.location_dest_id[0]);
  }
  const locations = locationIds.size
    ? await executeKw(uid, "stock.location", "read", [[...locationIds], ["warehouse_id"]])
    : [];
  const activeWarehouseIds = new Set(
    locations.map((l) => l.warehouse_id?.[0]).filter(Boolean),
  );
  const warehouses = allWarehouses.filter((w) => activeWarehouseIds.has(w.id));

  const products = {};
  for (const p of totals) {
    products[p.id] = {
      // "product" means stock-tracked to the app and the database. Odoo 18+
      // dropped that type: a tracked item is now "consu" with is_storable set.
      type: p.is_storable ? "product" : p.type || "product",
      free: Number(p.free_qty) || 0,
      onHand: Number(p.qty_available) || 0,
      forecast: Number(p.virtual_available) || 0,
      byWarehouse: {},
    };
  }

  // Still a few at a time — a burst of parallel reads is what Odoo throttles.
  const perWarehouse = [];
  for (let i = 0; i < warehouses.length; i += WAREHOUSE_READ_CONCURRENCY) {
    const batch = warehouses.slice(i, i + WAREHOUSE_READ_CONCURRENCY);
    perWarehouse.push(
      ...(await Promise.all(
        batch.map((w) =>
          executeKw(uid, "product.product", "read", [ids, fields], {
            context: { warehouse: w.id },
          }),
        ),
      )),
    );
  }

  perWarehouse.forEach((rows, i) => {
    const warehouseId = warehouses[i].id;
    for (const p of rows) {
      if (!products[p.id]) continue;
      products[p.id].byWarehouse[warehouseId] = {
        free: Number(p.free_qty) || 0,
        onHand: Number(p.qty_available) || 0,
        forecast: Number(p.virtual_available) || 0,
      };
    }
  });

  return {
    warehouses: warehouses.map((w) => ({ id: w.id, name: w.name })),
    products,
  };
}

// Odoo numbers a confirmed purchase.order P0####. Kept permissive on width,
// matching SALES_REFERENCE_PATTERN.
export const PO_NUMBER_PATTERN = /^P\d+$/;

/** A typed PO number as Odoo names it ("p01234 " -> "P01234"), or null if it isn't one. */
export function normalizePoNumber(value: unknown) {
  const ref = String(value ?? "").trim().toUpperCase();
  return PO_NUMBER_PATTERN.test(ref) ? ref : null;
}

/**
 * Finds a purchase order by its exact number. With `fuzzy`, falls back to the
 * same number written with other leading zeroes, for the same reason findOrder does (references get typed
 * without their leading zeroes): fine for confirming a typed number exists,
 * but never for raising a record against it.
 */
export async function findPurchaseOrder(
  uid,
  ref,
  fields = ["id", "name", "state", "partner_id"],
  { fuzzy = false } = {},
) {
  const exact = await executeKw(
    uid,
    "purchase.order",
    "search_read",
    [[["name", "=", ref]], fields],
    { limit: 1 },
  );
  if (exact.length || !fuzzy) return exact[0] || null;
  return findByNumberWithoutZeroes(uid, "purchase.order", ref, fields);
}
