import { useState } from "react";
import { Link2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import LinkSupplierDialog from "./LinkSupplierDialog";

/**
 * For Purchasing, under a supplier name typed by hand that has no Odoo supplier yet. Inside another
 * form, `step` names what Back returns to (ADR 0068).
 */
export default function LinkSupplierButton({ name, step }) {
  const [linking, setLinking] = useState(false);
  return (
    <>
      <Button type="button" variant="link" size="sm" className="h-auto w-fit gap-1 p-0 text-xs font-normal" onClick={() => setLinking(true)}>
        <Link2 size={12} aria-hidden="true" />
        Link to Odoo supplier
      </Button>
      {linking && <LinkSupplierDialog name={name} step={step} onClose={() => setLinking(false)} />}
    </>
  );
}
