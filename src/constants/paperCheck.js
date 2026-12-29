/**
 * The supplier's paper check (#2007). The database builds the same names
 * (`_ipas_paper_fact_label`) for the supplier's page and the history.
 */
export const PAPER_CHECK_PATH = "/check-papers";

export const paperCheckLink = (token, origin = window.location.origin) => `${origin}${PAPER_CHECK_PATH}#${token}`;

export const PAPER_CHECK_MAX_TRIES = 3;

export const PAPER_CHECK_CORRECT_BY_LABELS = { us: "We correct it", supplier: "The supplier corrects it" };

const NAMES = {
  consignee_name: "Consignee name",
  consignee_address: "Consignee address",
  weight: "Total weight (kg)",
  invoice_no: "Invoice number",
  packing_list_no: "Packing list number",
  waybill_no: "Bill of lading or waybill number",
};

export function paperFactLabel(key) {
  const [kind, number] = String(key).split(":");
  if (kind === "product") return `Product ${number}`;
  if (kind === "quantity") return `Quantity of product ${number}`;
  return NAMES[key] ?? String(key);
}
