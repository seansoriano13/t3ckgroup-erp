import { Link } from "react-router";

import { cn } from "@/lib/utils";
import { supplierPath } from "./supplierPath";

/**
 * A supplier's name wherever a record shows one (#1996). With an Odoo supplier id it opens their page,
 * and `from` names what Back goes to; without one it is the plain name. `backPath` is for a
 * window the address alone does not reopen (the Canvass).
 */
export default function SupplierName({ supplierId, name, from, backPath, className }) {
  if (!supplierId) return name ?? null;
  return (
    <Link
      to={supplierPath(supplierId)}
      state={{ backTo: from, backPath }}
      className={cn("break-words underline decoration-border underline-offset-2 hover:decoration-foreground", className)}
    >
      {name}
    </Link>
  );
}
