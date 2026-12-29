import { useQuery } from "@tanstack/react-query";

import { accreditationService } from "@/services/accreditationService";
import { accreditationKeys } from "./accreditationKeys";

/** Each linked supplier's accreditation on a Canvass, by Canvass supplier id. No answer, no badge. */
export function useCanvassAccreditation(canvassId, suppliers = []) {
  const who = suppliers.map((s) => `${s.id}:${s.odoo_supplier_id ?? s.supplier_name}`).join("\n");
  const { data } = useQuery({
    queryKey: accreditationKeys.canvass(canvassId, who),
    queryFn: () => accreditationService.canvassSuppliers(canvassId),
    enabled: Boolean(canvassId && who),
  });
  return new Map((data ?? []).map((row) => [row.supplier_id, row.accreditation]));
}
