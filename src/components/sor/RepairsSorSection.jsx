import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Wrench } from "lucide-react";

import { Button } from "../ui/button";
import SectionHeader from "../ui/SectionHeader";
import { repairKeys } from "../repairs/repairKeys";
import { useAuth } from "../../context/AuthContext";
import { canReadRepairs, getPermissionContext } from "../../utils/permissions";
import { repairService } from "../../services/repairService";
import { repairPath } from "../../constants/repairs";
import { daysLabel, daysWaiting } from "../../utils/repairs";

/**
 * "1 item in repair" on an SOR (#2011): its open items, for someone with full access to it (the database
 * answers with nothing otherwise). Renders nothing when there are none. Only a Repair list reader gets the
 * button that opens an item.
 */
export default function RepairsSorSection({ opportunityId }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canOpen = canReadRepairs(getPermissionContext(user));
  const { data: items = [] } = useQuery({
    queryKey: repairKeys.forSor(opportunityId),
    queryFn: () => repairService.forSor(opportunityId),
    enabled: Boolean(opportunityId),
    staleTime: 0,
  });
  if (items.length === 0) return null;
  const title = items.length === 1 ? "1 item in repair" : `${items.length} items in repair`;

  return (
    <section className="space-y-3" aria-label={title}>
      <SectionHeader
        title={
          <>
            <Wrench size={16} aria-hidden="true" />
            {title}
          </>
        }
        className="pb-2"
      />
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/50 px-4 py-3">
            <div className="min-w-0 space-y-1">
              <p className="break-words text-sm font-semibold text-foreground">{item.product}</p>
              <p className="break-words text-xs text-muted-foreground">
                {item.fault} · {daysLabel(daysWaiting(item))}
              </p>
            </div>
            {canOpen && (
              <Button type="button" variant="outline" size="sm" onClick={() => navigate(repairPath(item.id))}>
                Open
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
