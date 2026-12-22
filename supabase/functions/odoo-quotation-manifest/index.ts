// Lists what goes into an assembled quotation PDF: the order, plus every
// product brochure attached to the products on its lines, deduplicated and in
// the order those products first appear on the quotation.
//
// Returns metadata only — the bytes come one file at a time from
// odoo-quotation-file, so a 52 MB brochure set never has to fit in one JSON
// response.
//
// Brochures live on `product.document`, which _inherits ir.attachment, so the
// file itself hangs off the attachment's res_model/res_id — pointing at either
// the variant (product.product) or the template (product.template). Both are
// checked.
//
// `attached_on_sale` values accepted here are BOTH 'inside' and 'quotation'
// (Odoo 17 named the field `attached_on`; it is still returned under that name):
//   'inside'    — what Odoo merges into its own PDF Quote (today's setting)
//   'quotation' — customer-visible on the portal, NOT merged (after the flip)
// Accepting both means this works before and after that change, so the flip is
// purely about stopping Odoo's merge rather than a hard cutover.

import {
  corsHeaders,
  findOrderTree,
  isConfigured,
  jsonResponse,
  normalizeReference,
} from "../_shared/odoo.ts";
import { requireEmployee } from "../_shared/caller.ts";

const MERGEABLE_VISIBILITY = ["inside", "quotation"];

const DOCUMENT_SPEC = {
  fields: {
    name: {},
    mimetype: {},
    attached_on_sale: {},
    res_model: {},
    res_id: {},
    file_size: {},
    checksum: {},
    write_date: {},
  },
};

/** The quotation, its lines, and every document of each product: one Odoo call. */
const ORDER_SPEC = {
  name: {},
  state: {},
  order_line: {
    order: "sequence asc, id asc",
    fields: {
      display_type: {},
      product_id: {
        fields: {
          product_document_ids: DOCUMENT_SPEC,
          product_tmpl_id: { fields: { product_document_ids: DOCUMENT_SPEC } },
        },
      },
    },
  },
};

/** The products on the quotation, each once, in the order they first appear. */
function productsOf(order) {
  // Section and note lines carry no product.
  const byId = new Map();
  for (const line of order.order_line) {
    if (line.display_type || !line.product_id || byId.has(line.product_id.id)) continue;
    byId.set(line.product_id.id, line.product_id);
  }
  return [...byId.values()];
}

/**
 * The mergeable documents of those products, so the brochure pack follows the
 * order the customer reads; by name within one product. Odoo can hold the same
 * document against both a variant and its template; the merged PDF shows it once.
 */
function documentsOf(products) {
  const seen = new Set();
  const documents = [];
  for (const product of products) {
    const own = [...product.product_document_ids, ...(product.product_tmpl_id?.product_document_ids ?? [])]
      .filter((doc) => MERGEABLE_VISIBILITY.includes(doc.attached_on_sale))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const { attached_on_sale, ...doc } of own) {
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      documents.push({ ...doc, attached_on: attached_on_sale });
    }
  }
  return documents;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (!(await requireEmployee(req))) {
    return jsonResponse({ success: false, message: "Not signed in." }, 401);
  }

  if (!isConfigured()) {
    return jsonResponse({
      success: false,
      message: "Odoo integration is not configured on the server.",
    });
  }

  let salesReference;
  try {
    ({ salesReference } = await req.json());
  } catch {
    return jsonResponse({ success: false, message: "Invalid request body." });
  }

  const ref = normalizeReference(salesReference);
  if (!ref) {
    return jsonResponse({
      success: false,
      message: 'Enter a valid Sales Reference first — "S" followed by digits, e.g. S01237.',
    });
  }

  try {
    const order = await findOrderTree("sale.order", ref, ORDER_SPEC, { fuzzy: true });

    if (!order) {
      return jsonResponse({
        success: false,
        found: false,
        message: `No Odoo quotation found matching "${ref}".`,
      });
    }

    const products = productsOf(order);

    return jsonResponse({
      success: true,
      found: true,
      order: { id: order.id, name: order.name, state: order.state },
      products: products.length,
      documents: documentsOf(products),
    });
  } catch (err) {
    console.error("odoo-quotation-manifest error:", err);
    return jsonResponse({
      success: false,
      message: err instanceof Error ? err.message : "Could not list the quotation documents.",
    });
  }
});
