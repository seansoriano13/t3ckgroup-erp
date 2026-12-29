import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import StatusBadge from "../StatusBadge";
import { useAuth } from "../../context/AuthContext";
import { ITEM_STATUS, ITEM_STATUS_LABELS, MEMBER_SIDE } from "../../constants/purchaseRequest";
import { canvassService } from "../../services/canvassService";
import { purchaseRequestService } from "../../services/purchaseRequestService";
import { quoteHold } from "../../utils/canvassMath";
import { lineLocked } from "../../utils/canvassStatus";
import CanvassReasonDialog from "./CanvassReasonDialog";
import { expiredNote } from "./useCanvassWinnerActions";
import { canvassKeys } from "./queryKeys";
import { useRefreshRequest } from "./requestHooks";

const PURCHASE_STARTED = [ITEM_STATUS.TO_PURCHASE, ITEM_STATUS.PURCHASED];

/**
 * "Use the backup" on the request (#1998, spec #1994), for Purchasing: on a line that has a backup
 * and either can't be sourced or whose P0 with the winner is cancelled in Odoo. Using it is the
 * ordinary winner pick with its reason; the database drops the backup mark with it. A cancelled
 * line takes no winner, so it is not offered there.
 */
export default function BackupOffers({ request, items, actor }) {
  const requestId = request?.id;
  const refresh = useRefreshRequest(requestId);
  const [using, setUsing] = useState(null);

  const purchasing = actor?.side === MEMBER_SIDE.PURCHASING;
  const dead = (item) => item.status === ITEM_STATUS.CANNOT_SOURCE;
  const bought = (item) => Boolean(item.po_number) && PURCHASE_STARTED.includes(item.status);
  const candidates = purchasing ? items.filter((item) => dead(item) || bought(item)) : [];

  const { data: canvass } = useQuery({
    queryKey: canvassKeys.request(requestId),
    queryFn: () => canvassService.getForRequest(requestId),
    enabled: Boolean(requestId) && candidates.length > 0,
  });
  const backupOf = new Map((canvass?.backups ?? []).map((b) => [b.item_id, b]));
  const marked = candidates.filter((item) => backupOf.has(item.id));

  const poNumbers = [...new Set(marked.filter((item) => !dead(item)).map((item) => item.po_number))].sort();
  const { data: cancelledPos = [] } = useQuery({
    queryKey: [...canvassKeys.request(requestId), "cancelled-pos", poNumbers],
    queryFn: () => purchaseRequestService.cancelledPos(poNumbers),
    enabled: poNumbers.length > 0,
  });
  const offered = marked.filter((item) => dead(item) || cancelledPos.includes(item.po_number));

  const lockable = offered.filter((item) => lineLocked(item, false));
  const { data: unlockedIds } = useQuery({
    queryKey: [...canvassKeys.unlocks(requestId), "backup-offers", lockable.map((item) => item.id)],
    queryFn: () => canvassService.unlockedItemIds(lockable.map((item) => item.id)),
    enabled: lockable.length > 0,
  });

  if (offered.length === 0) return null;

  const supplierOf = (id) => {
    const supplier = canvass.suppliers.find((s) => s.id === id);
    return { id, name: supplier?.supplier_name ?? "the backup", validUntil: supplier?.valid_until ?? null };
  };

  return (
    <div className="flex flex-col gap-2">
      {offered.map((item) => {
        const backup = backupOf.get(item.id);
        const supplier = supplierOf(backup.supplier_id);
        const hold = quoteHold(supplier.validUntil);
        const locked = lineLocked(item, Boolean(unlockedIds?.has(item.id)));
        return (
          <div key={item.id} role="group" aria-label={`Backup for ${item.name}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
            <div className="min-w-0 flex-1 basis-60">
              <p className="break-words text-sm font-semibold text-foreground">
                {item.name}: {dead(item) ? ITEM_STATUS_LABELS[item.status] : `P0 ${item.po_number} cancelled`}
              </p>
              <p className="break-words text-xs text-muted-foreground">
                Backup: <span className="font-medium text-foreground">{supplier.name}</span> · Lost because: {backup.reason}
              </p>
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {hold.expired && <StatusBadge label="Quote expired" theme="red" />}
                <span>{hold.text}</span>
              </p>
              {locked && <p className="text-xs text-muted-foreground">This line is Purchased. A Super Admin can unlock it in the Canvass.</p>}
            </div>
            <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => setUsing({ item, supplier, lost: backup.reason })}>
              Use the backup
            </Button>
          </div>
        );
      })}
      {using && <UseBackupDialog {...using} onClose={() => setUsing(null)} onUsed={refresh} />}
    </div>
  );
}

/** The ordinary winner pick, asked from the request. */
function UseBackupDialog({ item, supplier, lost, onClose, onUsed }) {
  const { user } = useAuth();

  const use = async (reason) => {
    await canvassService.setWinner(item.id, supplier.id, reason, user?.id ?? null);
    const next = item.status === ITEM_STATUS.CANNOT_SOURCE ? " Attach its P0 to buy it." : "";
    toast.success(`${supplier.name} wins ${item.name}.${next}`);
    onUsed();
  };

  return (
    <CanvassReasonDialog
      open
      onOpenChange={(open) => !open && onClose()}
      crumbs={["Canvass", "Use the backup"]}
      title={`${supplier.name} wins ${item.name}?`}
      intro={`It lost before because: ${lost}. Say why it wins now.${expiredNote(supplier)}`}
      label="Why this supplier"
      placeholder="One line is enough."
      confirmLabel="Use the backup"
      onSubmit={use}
    />
  );
}
