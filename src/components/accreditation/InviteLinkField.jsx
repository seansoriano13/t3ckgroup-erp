import { Copy } from "lucide-react";

import { copySupplierLink } from "@/components/accreditation/copySupplierLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accreditationLink } from "@/constants/accreditation";

/** The supplier's link with its Copy button. Anyone holding it can act as the supplier. */
export default function InviteLinkField({ token }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <Input
        readOnly
        value={token ? accreditationLink(token) : ""}
        aria-label="Supplier link"
        containerClassName="min-w-0 flex-1"
        onFocus={(e) => e.target.select()}
      />
      <Button type="button" variant="outline" className="h-10 shrink-0 gap-1.5" disabled={!token} onClick={() => copySupplierLink(token)}>
        <Copy size={14} />
        Copy supplier link
      </Button>
    </div>
  );
}
