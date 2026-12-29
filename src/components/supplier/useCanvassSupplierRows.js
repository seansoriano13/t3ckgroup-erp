import { useQuery } from "@tanstack/react-query";

/**
 * Something about every supplier of a Canvass, read in one request, as a map by Canvass supplier id.
 * `suppliers` are the Canvass's own rows: their typed names and links are part of the key, so adding
 * or renaming one asks again.
 */
export function useCanvassSupplierRows(canvassId, suppliers, queryKey, queryFn) {
  const who = suppliers.map((s) => `${s.id}:${s.odoo_supplier_id ?? s.supplier_name}`).join("\n");
  const { data } = useQuery({
    queryKey: queryKey(canvassId, who),
    queryFn: () => queryFn(canvassId),
    enabled: Boolean(canvassId && who),
  });
  return new Map((data ?? []).map((row) => [row.supplier_id, row]));
}
