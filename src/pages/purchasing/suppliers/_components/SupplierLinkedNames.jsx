import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Link2 } from "lucide-react";

import LinerList from "@/components/record/LinerList";
import { supplierKeys } from "@/components/supplier/supplierKeys";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import SectionHeader from "@/components/ui/SectionHeader";
import { supplierService } from "@/services/supplierService";
import { formatDateOnly } from "@/utils/formatDate";

/** Purchasing sees which typed names count as this supplier, and can undo a link. */
export default function SupplierLinkedNames({ names }) {
  const queryClient = useQueryClient();
  const [unlinking, setUnlinking] = useState(null);
  const unlink = useMutation({
    mutationFn: (name) => supplierService.unlinkName(name),
    onSuccess: () => {
      toast.success("Name unlinked");
      setUnlinking(null);
      queryClient.invalidateQueries({ queryKey: supplierKeys.all });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <section className="space-y-3" aria-label="Typed names linked here">
      <SectionHeader
        title={
          <>
            <Link2 size={16} aria-hidden="true" className="text-muted-foreground" />
            Typed names linked here
          </>
        }
        description="Canvass suppliers typed by hand with these names count as this supplier."
      />
      <LinerList
        label="Linked names"
        rows={names.map((n) => ({
          key: n.typed_name,
          main: n.typed_name,
          mainWrap: true,
          sub: `Linked ${formatDateOnly(n.linked_on)}${n.linked_by ? ` by ${n.linked_by}` : ""}`,
          actions: (
            <Button type="button" variant="outline" size="sm" aria-label={`Unlink ${n.typed_name}`} onClick={() => setUnlinking(n.typed_name)}>
              Unlink
            </Button>
          ),
        }))}
      />
      <ConfirmDialog
        open={unlinking !== null}
        onOpenChange={(next) => !next && setUnlinking(null)}
        title={`Unlink “${unlinking}”?`}
        description="It stops counting as this supplier. You can link it again from a Canvass."
        confirmLabel="Unlink"
        onConfirm={() => unlink.mutate(unlinking)}
      />
    </section>
  );
}
