import { paperFactLabel } from "@/constants/paperCheck";

/**
 * What Purchasing can ask about an IPAS, in asking order, with our value where the IPAS knows it.
 * Product lines are numbered in PO order; a line with no quantity (a note on the PO) is not one.
 */
export function paperFactChoices(ipas) {
  const lines = (ipas.lines ?? []).filter((line) => Number(line?.quantity) > 0);
  const goods = lines.flatMap((line, index) => [
    { key: `product:${index + 1}`, hint: line.name, value: line.name ?? "" },
    { key: `quantity:${index + 1}`, hint: line.name, value: String(line.quantity) },
  ]);
  return [
    { key: "consignee_name", value: ipas.entity ?? "" },
    { key: "consignee_address", value: "" },
    ...goods,
    { key: "weight", value: "" },
    { key: "invoice_no", value: "" },
    { key: "packing_list_no", value: "" },
    { key: "waybill_no", value: "" },
  ].map((fact) => ({ ...fact, label: paperFactLabel(fact.key) }));
}
