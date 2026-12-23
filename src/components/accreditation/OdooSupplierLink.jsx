import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import toast from "react-hot-toast";

import CanvassSupplierField from "@/components/CanvassSupplierField";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import ModalShell from "@/components/ui/ModalShell";
import { accreditationService } from "@/services/accreditationService";

const EMPTY = { name: "", supplier: null };

/** Pick or change the Odoo supplier of an invite. The IPAS badge and the batch list follow it. */
export default function OdooSupplierLink({ accreditationId, invite }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [{ name, supplier }, setForm] = useState(EMPTY);
  const change = (next) => {
    if (!next) setForm(EMPTY);
    setOpen(next);
  };
  const save = useMutation({
    mutationFn: () => accreditationService.setOdooSupplier(invite.id, supplier),
    onSuccess: (result) => {
      if (result?.ok) {
        toast.success("Odoo supplier linked");
        change(false);
      } else toast.error(result?.reason === "cancelled" ? "This invite is cancelled" : "That did not work");
      queryClient.invalidateQueries({ queryKey: accreditationKeys.list });
      queryClient.invalidateQueries({ queryKey: accreditationKeys.record(accreditationId) });
    },
    onError: (error) => toast.error(error.message),
  });
  const title = invite.odoo_supplier_id ? "Change Odoo supplier" : "Link Odoo supplier";

  return (
    <>
      <Button type="button" variant="outline" className="gap-1.5" onClick={() => setOpen(true)}>
        <Link2 size={14} />
        {title}
      </Button>
      {open && (
        <ModalShell
          open
          onOpenChange={change}
          crumbs={["Accreditations", title]}
          dirty={name !== ""}
          discardWhat="change"
          actions={
            <Button disabled={!supplier || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          }
        >
          <FieldBox label="Odoo supplier" bare>
            <CanvassSupplierField
              label="Odoo supplier"
              value={name}
              onTyped={(typed) => setForm({ name: typed, supplier: null })}
              onPicked={(picked) => setForm({ name: picked.name, supplier: picked })}
            />
          </FieldBox>
        </ModalShell>
      )}
    </>
  );
}
