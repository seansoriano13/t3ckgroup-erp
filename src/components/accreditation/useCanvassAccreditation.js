import { useCanvassSupplierRows } from "@/components/supplier/useCanvassSupplierRows";
import { accreditationService } from "@/services/accreditationService";
import { accreditationKeys } from "./accreditationKeys";

/** Each linked supplier's accreditation on a Canvass, by Canvass supplier id. No answer, no badge. */
export function useCanvassAccreditation(canvassId, suppliers = []) {
  const rows = useCanvassSupplierRows(canvassId, suppliers, accreditationKeys.canvass, (id) => accreditationService.canvassSuppliers(id));
  return new Map([...rows].map(([id, row]) => [id, row.accreditation]));
}
