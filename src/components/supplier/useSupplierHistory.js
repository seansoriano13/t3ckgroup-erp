import { supplierService } from "@/services/supplierService";
import { supplierKeys } from "./supplierKeys";
import { useCanvassSupplierRows } from "./useCanvassSupplierRows";

/** The past of every supplier on a Canvass, by Canvass supplier id. */
export function useSupplierHistory(canvassId, suppliers = []) {
  return useCanvassSupplierRows(canvassId, suppliers, supplierKeys.canvassHistory, supplierService.getCanvassHistory);
}
