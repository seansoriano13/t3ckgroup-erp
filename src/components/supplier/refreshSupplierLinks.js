import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { supplierKeys } from "./supplierKeys";

/** A name was linked or unlinked: the supplier pages, the Canvass's history lines and its accreditation badges. */
export function refreshSupplierLinks(queryClient) {
  queryClient.invalidateQueries({ queryKey: supplierKeys.all });
  queryClient.invalidateQueries({ queryKey: accreditationKeys.canvasses });
}
