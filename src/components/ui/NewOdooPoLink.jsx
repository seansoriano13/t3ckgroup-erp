import { ArrowUpRight } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { cn } from "@/lib/utils";
import { ODOO_NEW_PO_URL } from "../../utils/odooLinks";

/**
 * Link to Odoo's blank purchase order form, in a new tab. The app writes nothing to Odoo.
 * `asButton` gives it the outline button look, for a record window's header.
 */
export default function NewOdooPoLink({ asButton = false }) {
  return (
    <ExternalLink
      href={ODOO_NEW_PO_URL}
      className={
        asButton
          ? cn(buttonVariants({ variant: "outline", size: "sm", className: "gap-1.5" }))
          : "inline-flex items-center gap-0.5 text-sm font-semibold text-foreground underline-offset-2 hover:underline"
      }
    >
      Create a PO in Odoo
      <ArrowUpRight aria-hidden size={asButton ? 14 : 12} />
    </ExternalLink>
  );
}
