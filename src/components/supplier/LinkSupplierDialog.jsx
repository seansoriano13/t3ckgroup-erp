import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import CanvassSupplierField from "@/components/CanvassSupplierField";
import { Button } from "@/components/ui/button";
import ModalShell from "@/components/ui/ModalShell";
import { supplierService } from "@/services/supplierService";
import { supplierKeys } from "./supplierKeys";

/** Says which Odoo supplier a typed name is. The Canvass keeps the name as typed. */
export default function LinkSupplierDialog({ name, onClose, step }) {
  const queryClient = useQueryClient();
  const [{ typed, picked }, setForm] = useState({ typed: "", picked: null });
  const save = useMutation({
    mutationFn: () => supplierService.linkName(name, picked),
    onSuccess: () => {
      toast.success(`${name} is now linked to ${picked.name}`);
      queryClient.invalidateQueries({ queryKey: supplierKeys.all });
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <ModalShell
      open
      onOpenChange={(next) => !next && onClose()}
      layer="dialog-over"
      step={step}
      crumbs={["Suppliers", "Link to Odoo supplier"]}
      dirty={typed !== ""}
      discardWhat="link"
      actions={
        <Button disabled={!picked || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Linking…" : "Link"}
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        Every Canvass where “{name}” was typed will count as the supplier you pick. The name on the Canvass stays as typed.
      </p>
      <CanvassSupplierField
        card
        label="Odoo supplier"
        placeholder="Type a name, then pick it"
        value={typed}
        onTyped={(value) => setForm({ typed: value, picked: null })}
        onPicked={(supplier) => setForm({ typed: supplier.name, picked: supplier })}
      />
    </ModalShell>
  );
}
