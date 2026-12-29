import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Briefcase } from "lucide-react";
import { opportunityService } from "../../services/opportunityService";
import { Link } from "react-router";
import { Button } from "../ui/button";
import { sorHref } from "../../utils/sorLink";

/**
 * The link from a task back to the SOR it was created for (issue #199), shared
 * by the individual task modal and the Group Task modal. It resolves its own
 * label from the SOR id, so it shows the same however the task was loaded —
 * a list read that doesn't embed the SOR, a by-id read that does.
 */
export default function SorLink({ opportunityId, variant = "block" }) {
  const { data: label } = useQuery({
    queryKey: ["sorLinkLabel", opportunityId],
    queryFn: () => opportunityService.getOpportunityLinkLabel(opportunityId),
    enabled: Boolean(opportunityId),
    staleTime: 5 * 60 * 1000,
  });

  if (!opportunityId || !label) return null;

  // A real link to the SOR's page: following it replaces the task window (ADR 0068), and Ctrl-click
  // opens it in a new tab.
  const href = sorHref(opportunityId);

  if (variant === "inline") {
    return (
      // Outlined, like the other pills (PropertyPill): this is navigation, and
      // red belongs to the modal's real actions (Rate, Delete) — ADR 0009.
      // Verb up front, the reference as a quieter tail after a divider (#1360).
      <Button asChild variant="outline" size="sm" className="max-w-full gap-2 font-semibold">
        <Link to={href} title={`Open SOR ${label}`}>
        <Briefcase size={15} />
        <span>Open SOR</span>
        <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
        <span className="max-w-[200px] truncate font-medium text-muted-foreground">
          {label}
        </span>
        <ArrowUpRight size={15} className="transition-transform group-hover/button:translate-x-0.5 group-hover/button:-translate-y-0.5" />
        </Link>
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 pt-2">
      <span className="flex items-center gap-1.5 pl-1 text-label font-bold tracking-wider text-muted-foreground uppercase">
        <Briefcase size={12} /> SOR
      </span>
      <Button
        asChild
        variant="ghost"
        className="h-auto justify-between gap-2 rounded-xl border border-border/50 bg-muted px-4 py-3 text-left text-sm font-bold text-foreground shadow-sm hover:bg-muted/70"
      >
        <Link to={href}>
          <span className="flex items-center gap-2">
            <Briefcase size={14} />
            {label}
          </span>
          <ArrowUpRight size={14} className="text-muted-foreground" />
        </Link>
      </Button>
    </div>
  );
}
