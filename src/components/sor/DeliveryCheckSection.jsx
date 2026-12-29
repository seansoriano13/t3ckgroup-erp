import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Link2, Truck } from "lucide-react";
import toast from "react-hot-toast";

import { Button } from "../ui/button";
import { DELIVERY_STATE, DELIVERY_STATE_LABELS, deliveryPath } from "../../constants/deliveries";
import { deliveryKey } from "../../hooks/useDeliveryCheck";
import { formatManilaDateTime } from "../../lib/manilaDate";
import { deliveryService } from "../../services/deliveryService";

/**
 * "Check before leaving" on an SOR (#2012), once goods are bought or a check exists. The database sends
 * nothing to someone who may not see it, so then this renders nothing. It never blocks the SOR.
 */
export default function DeliveryCheckSection({ opportunityId }) {
  const { data } = useQuery({
    queryKey: deliveryKey(opportunityId),
    queryFn: () => deliveryService.get(opportunityId),
    enabled: Boolean(opportunityId),
    staleTime: 0,
  });
  if (!data?.checks) return null;
  const last = data.checks.at(-1);
  if (!last && !(data.ready && data.can_write)) return null;
  return <Card opportunityId={opportunityId} data={data} last={last} />;
}

function Card({ opportunityId, data, last }) {
  const navigate = useNavigate();

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${deliveryPath(opportunityId)}`);
      toast.success("Link copied");
    } catch {
      toast.error("The link could not be copied.");
    }
  };

  return (
    <section aria-label="Delivery check" className="mx-6 mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 max-sm:mx-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">Delivery check</p>
        <p className="text-xs text-muted-foreground">
          {!last
            ? "Not checked yet."
            : last.state === DELIVERY_STATE.OPEN
              ? `Trip ${last.trip} is being checked.`
              : [`Trip ${last.trip}: ${DELIVERY_STATE_LABELS[last.state]}`, last.saved_by_name, formatManilaDateTime(last.saved_at)]
                  .filter(Boolean)
                  .join(" · ")}
        </p>
      </div>
      {data.can_write && (
        <Button type="button" variant="ghost" size="icon" aria-label="Copy the check's link" title="Copy the check's link" onClick={copyLink}>
          <Link2 size={16} />
        </Button>
      )}
      <Button type="button" variant="outline" className="h-10 max-sm:w-full" onClick={() => navigate(deliveryPath(opportunityId))}>
        <Truck size={16} />
        {data.can_write ? "Check before leaving" : "See the check"}
      </Button>
    </section>
  );
}
