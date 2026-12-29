import { useQuery } from "@tanstack/react-query";

import { supplierService } from "@/services/supplierService";
import { supplierKeys } from "./supplierKeys";

/**
 * The past of every supplier on a Canvass, read in one request. `suppliers` are the Canvass's own rows,
 * so adding one asks again. Returns a map by Canvass supplier id.
 */
export function useSupplierHistory(canvassId, suppliers = []) {
  const who = suppliers.map((s) => `${s.id}:${s.odoo_supplier_id ?? s.supplier_name}`).join("\n");
  const { data } = useQuery({
    queryKey: supplierKeys.canvassHistory(canvassId, who),
    queryFn: () => supplierService.getCanvassHistory(canvassId),
    enabled: Boolean(canvassId && who),
  });
  return new Map((data ?? []).map((row) => [row.supplier_id, row]));
}
