import { TriangleAlert } from "lucide-react";
import { Link } from "react-router";

import { canvassHistoryText } from "@/utils/supplierPage";
import { supplierPath } from "./supplierPath";

/**
 * The one line about a supplier's past under their name on the Canvass (#1997). It only informs. The
 * problems open the list on their page; `from` and `backPath` are the way back, as on SupplierName.
 */
export default function SupplierHistoryLine({ history, from, backPath }) {
  const words = canvassHistoryText(history);
  if (!words) return null;
  if (history.no_orders) {
    return (
      <p className="text-xs text-muted-foreground print:hidden" data-testid="past-problems">
        {words}
      </p>
    );
  }
  return (
    <p className="text-xs print:hidden" data-testid="past-problems">
      <Link
        to={`${supplierPath(history.odoo_supplier_id)}#problems`}
        state={{ backTo: from, backPath }}
        title="Problems in the last 12 months. Opens the list on their page."
        className="inline-flex items-start gap-1 text-amber-11 underline decoration-amber-7 underline-offset-2 hover:decoration-amber-11"
      >
        <TriangleAlert size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
        {words}
      </Link>
    </p>
  );
}
