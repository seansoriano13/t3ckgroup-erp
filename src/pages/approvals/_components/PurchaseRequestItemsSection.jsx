import { useQuery } from "@tanstack/react-query";
import { DetailSection } from "@/components/ui/DetailParts";
import { purchaseRequestKeys } from "../../../components/purchase-request/queryKeys";
import { purchaseRequestService } from "../../../services/purchaseRequestService";

/**
 * What is on a Purchase Request, without prices: the approver approves the need, not the price. Used by
 * the Purchase Requests review panel and by the engine's review panel as the type's own slot.
 */
export function PurchaseRequestItemsSection({ requestId }) {
  const items = useQuery({
    queryKey: purchaseRequestKeys.items(requestId),
    queryFn: () => purchaseRequestService.listItems(requestId),
  });
  return (
    <DetailSection title="Items">
      {items.isLoading ? (
        <p className="text-[13px] text-muted-foreground">Loading items…</p>
      ) : items.isError ? (
        <p className="text-[13px] text-muted-foreground">The items could not be loaded. Open the request to see them.</p>
      ) : (items.data ?? []).length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No items yet.</p>
      ) : (
        <ul className="divide-y divide-border/70" aria-label="Items on this request">
          {items.data.map((line) => (
            <li key={line.id} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
              <span className="min-w-0">
                <span className="font-medium text-foreground">{line.name}</span>
                {line.description && <span className="block truncate text-muted-foreground">{line.description}</span>}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {Number(line.quantity)} {line.unit ?? ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}
