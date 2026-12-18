// Confirms an Odoo purchase order exists and reports what it bought, so the PO
// number purchasing types against a procurement request is a verified fact
// rather than free text.
//
// Fires once per resolved request item — tens of invocations a month, not one
// per page view.
//
// Odoo credentials live only in function secrets (see ../_shared/odoo.ts) — the
// browser never talks to Odoo directly. Deploy with the default JWT
// verification ON (i.e. do NOT pass --no-verify-jwt) so only a signed-in
// employee's session can trigger a lookup.
//
// Follows odoo-sor-lookup's contract: a normal miss (bad format, no such order)
// comes back as a 200 with `found: false`, never an error. The caller
// distinguishes "Odoo says no" from "Odoo did not answer", because the first is
// a real answer and the second must not read as one.
//
// Two modes (#548):
//   - lookup (no `itemId`): the plain check above.
//   - save (`itemId`, `poNumber`, optional `action`, default "attach"): asks Odoo,
//     then calls the database as the signed-in caller. The browser never sends
//     a verdict or a P0 fact.
//       attach (#684): reads the P0 as it stands in Odoo and calls
//         purchase_request_item_attach_po (#724: with `orderEarly` and `orderEarlyReason` from
//         the body when buying has not opened yet; #804: with the P0 rows picked for the item's
//         Odoo product, from _shared/p0Matching.ts, and a `warning` when the P0 has no row for it), which sets the line from it (an RFQ
//         stays To purchase; a confirmed P0 is Purchased, or Received once
//         everything arrived). Odoo must answer; a P0 is never attached unseen.
//         #730: it then raises the P0's IPAS, or adds the line's SOR to the live one, and answers `ipas`.
//       attach (#809): the answer also carries `offer` (_shared/p0Offer.ts): the other items this P0 covers.
//       attach_many (#809): no itemId; `itemIds` and the same P0 read once; answers `results` per item.
//       ipas (#730): retries that step for a line whose Odoo did not answer ("IPAS to create").
//       correct (#549): purchase_request_item_apply_po_check swaps the P0 on a
//         Purchased line (verified / refused naming the PO / saved as not checked).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { callerEmail, requireEmployee } from "../_shared/caller.ts";
import { readPo } from "../_shared/odooIpasCopy.ts";
import { readP0s } from "../_shared/odooP0.ts";
import { lacksRowForProduct, pickedLineIds } from "../_shared/p0Matching.ts";
import { buildAttachOffer, type AttachOffer, type OfferItem } from "../_shared/p0Offer.ts";
import { type OdooP0, p0Facts, p0UnitPrice } from "../_shared/p0Suggestions.ts";
import {
  authenticate,
  corsHeaders,
  executeKw,
  findPurchaseOrder,
  isConfigured,
  jsonResponse,
  normalizePoNumber,
} from "../_shared/odoo.ts";

// A typed number is confirmed with a fuzzy fallback (references get typed
// without their leading zeroes), and only the fields this function reports.
const ORDER_FIELDS = [
  "id",
  "name",
  "state",
  "partner_id",
  "date_order",
  "date_planned",
  "amount_total",
];
const findOrderByNumber = (uid: number, ref: string) =>
  findPurchaseOrder(uid, ref, ORDER_FIELDS, { fuzzy: true });

async function fetchOrderProducts(uid: number, orderId: number) {
  const lines = await executeKw(
    uid,
    "purchase.order.line",
    "search_read",
    [
      [["order_id", "=", orderId]],
      ["product_id", "name", "product_qty", "product_uom_id", "price_unit", "date_planned"],
    ],
    { order: "sequence asc" },
  );

  return lines
    .map((l: Record<string, unknown>) => ({
      // product_id comes back as [id, display_name]; the display name is the
      // canonical Odoo product name, which is exactly what sales needs to
      // search for once the record exists.
      id: Array.isArray(l.product_id) ? l.product_id[0] : null,
      name: Array.isArray(l.product_id) ? l.product_id[1] : l.name || "",
      quantity: l.product_qty || 0,
      unit: Array.isArray(l.product_uom_id) ? l.product_uom_id[1] : "",
      price_unit: Number(l.price_unit) || 0,
      date_planned: l.date_planned ? String(l.date_planned).slice(0, 10) : null,
    }))
    .filter((p: { name: string }) => p.name);
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

/**
 * What Odoo said about a PO, in the three words the database's server-only
 * path understands: 'found', 'not_found' (a real "no such order") or
 * 'unreachable' (not configured, down, rate-limited — Odoo did not answer).
 */
async function askOdoo(ref: string) {
  if (!isConfigured()) return { answer: "unreachable", message: "Odoo integration is not configured on the server." };
  try {
    const uid = await authenticate();
    const order = await findOrderByNumber(uid, ref);
    if (!order) return { answer: "not_found", message: `No Odoo purchase order found matching "${ref}".` };
    return { answer: "found", order, uid };
  } catch (err) {
    console.error("odoo-po-verify error:", err);
    return { answer: "unreachable", message: err instanceof Error ? err.message : "Odoo lookup failed." };
  }
}

/**
 * The actions that save a PO on an item. Each is a verdict the database makes
 * from Odoo's answer; the browser never names the verdict. "attach" (#684)
 * sets the line from the P0; "correct" (#549) swaps the PO on a Purchased item.
 */
const PO_ACTIONS = new Set(["attach", "correct", "ipas"]);

/**
 * #730: raises the IPAS of an attached P0, or adds the line's SOR to the live one. The server reads the PO
 * from Odoo itself (the same read as odoo-po-ipas) and the database decides: raised, SOR added, filed (nothing
 * added), or Odoo silent (the line is flagged "IPAS to create" for a retry). Never throws: the P0 stays attached
 * whatever happens here.
 */
async function autoIpas(admin: ReturnType<typeof createClient>, email: string, itemId: string, po: string) {
  try {
    // readPo never throws: Odoo not answering comes back as the verdict "unavailable", and the database
    // then flags the line "IPAS to create" itself. Only that case is a pending retry.
    const answer = await readPo(po);
    const { data, error } = await admin.rpc("purchase_request_item_auto_ipas", {
      p_actor_email: email,
      p_item_id: itemId,
      p_verdict: answer.verdict,
      p_odoo_copy: answer.verdict === "found" ? answer.copy : null,
    });
    if (error) {
      // A database refusal (not Purchasing, no verified P0, ...) is an error to show, not a pending flag.
      console.error("odoo-po-verify auto IPAS error:", error.message);
      return { result: "error", message: refusalText(error.message) };
    }
    return data as { result: string; message: string; ipas_id?: string | null; ipas_number?: string | null };
  } catch (err) {
    console.error("odoo-po-verify auto IPAS error:", err);
    return { result: "error", message: "The IPAS could not be raised. The P0 stays attached; try again." };
  }
}

/** The database's refusal, without the function name it leads with. */
const refusalText = (message: string) => message.replace(/^[a-z_]+: /, "");

/** What the attach of one item gave back: the saved item and its IPAS answer, or the refusal to show. */
type AttachResult =
  | { ok: true; item: Record<string, unknown>; ipas: unknown; warning: string | null; items: OfferItem[] }
  | { ok: false; refused: boolean; message: string; code?: string };

/** Said when the P0 has no line for the item's Odoo product (#804). */
const NO_ROW_WARNING = "This P0 has no line for this product. It may be the wrong P0.";

/**
 * #804: attaches one P0 to one Requested Item. This is the per-item body of the attach action; the
 * bulk attach (#809) calls it once per item with the same P0 read. It reads the item and its sibling items
 * on the request, picks the P0 rows for the item's Odoo product (pickedLineIds: none when another open item
 * shares the product), sets the line from the P0's facts, stores the picked rows, records the product and the
 * Actual cost, and raises the IPAS (unless `raiseIpas` is false: the bulk attach raises it once
 * after all its items). Never throws on a refusal; returns it as `ok: false`. On success it also
 * returns the request's items as they were before the attach, for the offer (#809).
 */
async function attachP0ToItem(
  admin: ReturnType<typeof createClient>,
  email: string,
  itemId: string,
  p0: OdooP0,
  order: OrderEarly,
  raiseIpas = true,
): Promise<AttachResult> {
  const { data: target } = await admin
    .from("purchase_request_items")
    .select("request_id, quantity, status")
    .eq("id", itemId)
    .maybeSingle();
  if (!target) return { ok: false, refused: true, message: "This line was not found." };
  const { data: siblings } = await admin
    .from("purchase_request_items")
    .select("id, name, quantity, status, odoo_product_id, po_number")
    .eq("request_id", target.request_id);
  // The item is being attached now, so the P0 it had (if any) does not count against it.
  const items: OfferItem[] = ((siblings ?? []) as OfferItem[]).map((i) => (i.id === itemId ? { ...i, po_number: null } : i));
  const self = items.find((i) => i.id === itemId);
  if (!self) return { ok: false, refused: true, message: "This line was not found." };
  // #833: a Received line cannot take another P0.
  if (self.status === "received" || target.status === "received") {
    return { ok: false, refused: true, message: "This line is already received, so it can't take another P0." };
  }

  const picked = pickedLineIds(p0, self, items);
  const facts = p0Facts(p0, self.odoo_product_id, picked, target.quantity ?? null);
  if (!facts) {
    return { ok: false, refused: true, message: `${p0.name} is cancelled in Odoo, so it can't be attached.` };
  }

  const { data, error } = await admin.rpc("purchase_request_item_attach_po", {
    p_actor_email: email,
    p_item_id: itemId,
    p_po_number: p0.name,
    p_facts: facts,
    // #724: Order early. The database decides whether the SOR's stage needs it.
    p_order_early: order.orderEarly,
    p_order_early_reason: order.orderEarlyReason,
    // #804: the P0 rows picked for this item's product (empty when none).
    p_line_ids: picked,
  });
  if (error) {
    // "Buying opens here" refusal: the screen offers Order early instead of just showing the text.
    // The database names it in the error's hint, the repo's refusal code.
    const code = error.hint === "buying_not_open" ? "buying_not_open" : undefined;
    return { ok: false, refused: true, message: refusalText(error.message), ...(code ? { code } : {}) };
  }
  // #688: remember the Odoo product on the P0 line, so a new S0 line for the same product can ask "Is this yours?".
  // The attach already stands, so a miss here is logged, not fatal (the same as the Actual cost call below).
  const { error: boughtError } = await admin
    .from("purchase_request_items")
    .update({ bought_product_id: facts.bought_product_id })
    .eq("id", itemId);
  if (boughtError) console.error("odoo-po-verify bought product error:", boughtError.message);
  // The P0's price is the Component's Actual cost (#686), sent in its own currency: the database turns a
  // foreign one into pesos at the Canvass winner's rate. The attach already stands, so a miss here is logged, not fatal.
  const actual = p0UnitPrice(p0, self.odoo_product_id, picked);
  const { error: priceError } = await admin.rpc("costing_set_p0_price", {
    p_actor_email: email,
    p_item_id: itemId,
    p_price: actual.price,
    p_currency: actual.currency,
  });
  if (priceError) console.error("odoo-po-verify actual cost error:", priceError.message);
  // #730: the IPAS follows the attach. A miss here never undoes it.
  const ipas = raiseIpas ? await autoIpas(admin, email, itemId, p0.name) : null;
  return {
    ok: true,
    item: { ...data, bought_product_id: facts.bought_product_id },
    ipas,
    // #798 review: the target item always gets the warning, whatever its status (Received and Purchased too).
    warning: lacksRowForProduct(p0, self) ? NO_ROW_WARNING : null,
    items,
  };
}

/**
 * #809: attaches one P0 to several items of one request in one call. Odoo is read once; each item then
 * goes through attachP0ToItem in its own try/catch, so one failure does not stop the others. The IPAS
 * is raised or extended once after the loop (raiseIpasAfterMany), so the P0 gets its IPAS only after all
 * the items are on it.
 */
async function attachManyToItems(
  admin: ReturnType<typeof createClient>,
  email: string,
  itemIds: string[],
  p0: OdooP0,
  order: OrderEarly,
) {
  const results: Array<{ itemId: string; ok: boolean; status?: string; message?: string; code?: string; warning: string | null; ipas?: string; ipasResult?: string; ipasId?: string | null; ipasNumber?: string | null }> = [];
  const attached: string[] = [];
  for (const itemId of itemIds) {
    try {
      const result = await attachP0ToItem(admin, email, itemId, p0, order, false);
      if (result.ok) {
        attached.push(itemId);
        results.push({ itemId, ok: true, status: String(result.item.status ?? ""), warning: result.warning });
      } else {
        results.push({ itemId, ok: false, message: result.message, warning: null, ...(result.code ? { code: result.code } : {}) });
      }
    } catch (err) {
      console.error("odoo-po-verify attach many error:", err);
      results.push({ itemId, ok: false, warning: null, message: err instanceof Error ? err.message : "The P0 could not be attached to this item." });
    }
  }
  return { results, attached };
}

/**
 * #809: the IPAS step after a bulk attach, run once. All the items sit on one request, so on one SOR: a single
 * call raises the P0's IPAS or adds that SOR to the live one. The answer is named on every attached item.
 * A miss never undoes an attach.
 */
async function raiseIpasAfterMany(
  admin: ReturnType<typeof createClient>,
  email: string,
  poNumber: string,
  results: Array<{ itemId: string; ipas?: string; ipasResult?: string; ipasId?: string | null; ipasNumber?: string | null }>,
  attached: string[],
) {
  if (!attached.length) return results;
  const ipas = await autoIpas(admin, email, attached[0], poNumber);
  if (!ipas.message || ipas.result === "not_project") return results;
  for (const row of results.filter((r) => attached.includes(r.itemId))) {
    row.ipas = ipas.message;
    row.ipasResult = ipas.result;
    row.ipasId = ipas.ipas_id ?? null;
    row.ipasNumber = ipas.ipas_number ?? null;
  }
  return results;
}

type OrderEarly = { orderEarly: boolean; orderEarlyReason: string | null };

/**
 * The order-early fields of an attach body (#724). A reason that is not text is refused, not dropped:
 * a silent null would record an early order with no reason on it.
 */
function readOrderEarly(body: Record<string, unknown>): { ok: true; order: OrderEarly } | { ok: false; message: string } {
  const orderEarly = body.orderEarly === true;
  if (orderEarly && typeof body.orderEarlyReason !== "string") {
    return { ok: false, message: "Give a reason for ordering early." };
  }
  return {
    ok: true,
    order: { orderEarly, orderEarlyReason: typeof body.orderEarlyReason === "string" ? body.orderEarlyReason : null },
  };
}

type AttachSetup =
  | { ok: true; ref: string; email: string; admin: ReturnType<typeof createClient>; p0: OdooP0; order: OrderEarly }
  | { ok: false; response: Response };

/**
 * The steps both attach actions share (#684, #809): the PO number, the caller, the order-early fields,
 * Odoo's answer, and the P0 read once from Odoo. A number Odoo does not have, or does not answer for,
 * is refused here, before any item is touched. The P0 is never attached unseen.
 */
async function setUpAttach(req: Request, body: Record<string, unknown>, ref: string | null): Promise<AttachSetup> {
  if (!ref) {
    return {
      ok: false,
      response: jsonResponse({ success: false, refused: true, message: 'Enter a valid PO Number — "P" followed by digits, e.g. P01234.' }),
    };
  }
  const email = await callerEmail(req);
  if (!email) {
    return { ok: false, response: jsonResponse({ success: false, refused: true, message: "Sign in to change an item." }, 401) };
  }
  const order = readOrderEarly(body);
  if (!order.ok) return { ok: false, response: jsonResponse({ success: false, refused: true, message: order.message }) };

  const odoo = await askOdoo(ref);
  if (odoo.answer === "not_found") return { ok: false, response: jsonResponse({ success: false, refused: true, message: odoo.message }) };
  if (odoo.answer !== "found") {
    return { ok: false, response: jsonResponse({ success: false, message: `${odoo.message} The P0 was not attached; try again.` }) };
  }
  try {
    // Read the P0 as it stands now; its own number is the canonical one (a typed one may have lost zeroes).
    const seen = odoo as unknown as { uid: number; order: { id: number } };
    const [p0] = await readP0s(seen.uid, [["id", "=", seen.order.id]], 1);
    if (!p0) {
      return { ok: false, response: jsonResponse({ success: false, refused: true, message: `${ref} is not in Odoo, so it can't be attached.` }) };
    }
    return { ok: true, ref, email, admin: createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY), p0, order: order.order };
  } catch (err) {
    console.error("odoo-po-verify attach error:", err);
    return { ok: false, response: jsonResponse({ success: false, message: err instanceof Error ? err.message : "Odoo lookup failed." }) };
  }
}

/**
 * #809: the items of a bulk attach must all exist and all sit on one request. Returns the refusal
 * to show, or null when they do.
 */
async function refuseUnlessOneRequest(admin: ReturnType<typeof createClient>, itemIds: string[]): Promise<string | null> {
  const { data, error } = await admin.from("purchase_request_items").select("id, request_id").in("id", itemIds);
  if (error) {
    console.error("odoo-po-verify attach many items error:", error.message);
    return "Couldn't read the items. Nothing was attached; try again.";
  }
  const rows = (data ?? []) as Array<{ id: string; request_id: string }>;
  if (rows.length !== itemIds.length) return "One or more of these items was not found. Nothing was attached.";
  if (new Set(rows.map((row) => row.request_id)).size > 1) {
    return "These items are on more than one request. Attach a P0 from one request at a time. Nothing was attached.";
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ success: false, message: "Invalid request body." });
  }
  const { poNumber, itemId } = body;
  const ref = normalizePoNumber(poNumber);

  // #809: one P0 attached to several items of one request. Same checks as the single attach; the
  // database refuses a non-Purchasing caller for each item.
  if (body.action === "attach_many") {
    const itemIds = Array.isArray(body.itemIds)
      ? [...new Set(body.itemIds.filter((id): id is string => typeof id === "string" && id !== ""))]
      : [];
    if (!itemIds.length) {
      return jsonResponse({ success: false, refused: true, message: "Pick at least one item to attach the P0 to." });
    }
    // Odoo is read once for the whole batch; a P0 Odoo does not have is refused here, before any item.
    const setup = await setUpAttach(req, body, ref);
    if (!setup.ok) return setup.response;
    const refusal = await refuseUnlessOneRequest(setup.admin, itemIds);
    if (refusal) return jsonResponse({ success: false, refused: true, message: refusal });
    try {
      const { results, attached } = await attachManyToItems(setup.admin, setup.email, itemIds, setup.p0, setup.order);
      // #730: one IPAS step for the whole batch, after all the items.
      await raiseIpasAfterMany(setup.admin, setup.email, setup.ref, results, attached);
      return jsonResponse({ success: true, results });
    } catch (err) {
      console.error("odoo-po-verify attach many error:", err);
      return jsonResponse({ success: false, message: err instanceof Error ? err.message : "Odoo lookup failed." });
    }
  }

  // Save mode (#548): an item is given, so the server checks the PO and makes
  // the move itself. Without an item this is the plain lookup below.
  if (itemId) {
    const action = String(body.action ?? "attach");
    if (!PO_ACTIONS.has(action)) {
      return jsonResponse({ success: false, refused: true, message: `${action} is not a PO action.` });
    }
    if (action === "attach") {
      const setup = await setUpAttach(req, body, ref);
      if (!setup.ok) return setup.response;
      try {
        const result = await attachP0ToItem(setup.admin, setup.email, itemId as string, setup.p0, setup.order);
        if (!result.ok) {
          return jsonResponse({ success: false, refused: result.refused, message: result.message, ...(result.code ? { code: result.code } : {}) });
        }
        // #809: the other items this P0 covers, built from the same Odoo read (ADR 0044).
        const offer: AttachOffer = buildAttachOffer(setup.p0, result.items, itemId as string);
        return jsonResponse({
          success: true,
          verdict: "verified",
          item: result.item,
          ipas: result.ipas,
          offer,
          ...(result.warning ? { warning: result.warning } : {}),
        });
      } catch (err) {
        console.error("odoo-po-verify attach error:", err);
        return jsonResponse({ success: false, message: err instanceof Error ? err.message : "Odoo lookup failed." });
      }
    }
    if (!ref) {
      return jsonResponse({
        success: false,
        refused: true,
        message: 'Enter a valid PO Number — "P" followed by digits, e.g. P01234.',
      });
    }
    const email = await callerEmail(req);
    if (!email) {
      return jsonResponse({ success: false, refused: true, message: "Sign in to change an item." }, 401);
    }

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // #730: retry "IPAS to create" for a line whose P0 is already attached. The P0 is the line's own.
    if (action === "ipas") {
      const { data: line } = await admin.from("purchase_request_items").select("po_number").eq("id", itemId).maybeSingle();
      if (!line?.po_number) return jsonResponse({ success: false, refused: true, message: "Attach a P0 to this line first." });
      const ipas = await autoIpas(admin, email, itemId as string, line.po_number);
      return jsonResponse({ success: ipas.result !== "unavailable" && ipas.result !== "error", ipas, message: ipas.message });
    }

    const odoo = await askOdoo(ref);
    // The P0 as Odoo names it: a number typed without its leading zeroes is saved as the real one.
    const found = odoo.answer === "found" ? normalizePoNumber((odoo as { order?: { name?: unknown } }).order?.name) : null;

    const { data, error } = await admin.rpc("purchase_request_item_apply_po_check", {
      p_actor_email: email,
      p_item_id: itemId,
      p_action: action,
      p_po_number: found ?? ref,
      p_odoo: odoo.answer,
    });
    if (error) {
      return jsonResponse({ success: false, refused: true, message: refusalText(error.message) });
    }
    return jsonResponse({
      success: true,
      verdict: odoo.answer === "found" ? "verified" : "not_checked",
      item: data,
      ...(odoo.answer === "unreachable" ? { message: odoo.message } : {}),
    });
  }

  // The plain lookup returns a P0's supplier, totals and lines, so only a signed-in employee may
  // ask. The gateway's JWT check alone lets the public anon key through.
  if (!(await requireEmployee(req))) {
    return jsonResponse({ success: false, refused: true, message: "Sign in to look up a P0." }, 401);
  }

  if (!isConfigured()) {
    // Not an outage — the integration was never wired up. Same shape as a
    // transport failure so the caller parks the row rather than asserting the
    // PO does not exist.
    return jsonResponse({
      success: false,
      message: "Odoo integration is not configured on the server.",
    });
  }

  if (!ref) {
    return jsonResponse({
      success: true,
      found: false,
      message: 'Enter a valid PO Number — "P" followed by digits, e.g. P01234.',
    });
  }

  try {
    const uid = await authenticate();
    const order = await findOrderByNumber(uid, ref);

    if (!order) {
      return jsonResponse({
        success: true,
        found: false,
        message: `No Odoo purchase order found matching "${ref}".`,
      });
    }

    const products = await fetchOrderProducts(uid, order.id);

    return jsonResponse({
      success: true,
      found: true,
      order: {
        id: order.id,
        name: order.name,
        state: order.state,
        supplier: Array.isArray(order.partner_id) ? order.partner_id[1] : null,
        ordered_on: order.date_order || null,
        date_planned: order.date_planned ? String(order.date_planned).slice(0, 10) : null,
        amount_total: Number(order.amount_total) || 0,
      },
      products,
    });
  } catch (err) {
    console.error("odoo-po-verify error:", err);
    // success:false means "could not check", which the caller parks as
    // PENDING_VERIFICATION. It must never collapse into found:false.
    return jsonResponse({
      success: false,
      message: err instanceof Error ? err.message : "Odoo lookup failed.",
    });
  }
});
