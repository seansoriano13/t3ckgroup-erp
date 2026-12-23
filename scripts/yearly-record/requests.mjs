/**
 * What the PDF job's browser may ask for (#1848). Its requests carry the service-role key, so this is what
 * keeps the job read-only: table reads, the functions a print reads through, and two private buckets.
 */

/** The database functions the print documents read through. None of them writes. */
const READ_FUNCTIONS = new Set([
  "canvass_po_suppliers",
  "costing_can_decide_loss",
  "costing_component_purchases",
  "costing_landed_costs",
  "costing_matrix_header",
  "costing_matrix_read",
  "ipas_can_read_bank_details",
  "ipas_landed_cost",
  "ipas_sor_headers",
  "ipas_summaries_for_sor",
  "ipas_worked_on",
  "transmittal_line_refs",
])

const BUCKETS = ["signatures", "transmittal-packing-lists"]
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"]

/** "app" (the harness and the app's code), "font", "data" (a read that gets the key), or null to refuse. */
export function kindOfRequest({ method, url }, { supabaseUrl, harnessOrigin }) {
  const { origin, hostname, pathname } = new URL(url)
  const get = method === "GET" || method === "HEAD"
  if (origin === harnessOrigin) return get ? "app" : null
  if (FONT_HOSTS.includes(hostname)) return get ? "font" : null
  if (origin !== new URL(supabaseUrl).origin) return null

  const [, rpc] = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(pathname) ?? []
  if (rpc) return READ_FUNCTIONS.has(rpc) && (get || method === "POST") ? "data" : null
  if (/^\/rest\/v1\/[a-z0-9_]+$/.test(pathname)) return get ? "data" : null
  return get && BUCKETS.some((bucket) => pathname.startsWith(`/storage/v1/object/${bucket}/`)) ? "data" : null
}
