import { Lock, Shield } from "lucide-react";

import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/utils";
import { inCardOrder, rightsSummary, STARTING_GROUPS } from "./accessGroups";

/**
 * The one Access Group picker (#1836), on the Access page and the employee form: every group as a
 * card with its switch. A group the viewer may not give or take stays on screen, locked, and the
 * lock says why (a Hover detail).
 */
export default function AccessGroupPicker({ groups, selected, refusals = {}, onToggle, disabled = false }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="access-group-picker">
      {inCardOrder(groups).map((group) => (
        <GroupSwitch
          key={group.id}
          group={group}
          checked={selected.has(group.id)}
          refusal={refusals[group.id]}
          disabled={disabled}
          onChange={(on) => onToggle(group.id, on)}
        />
      ))}
    </div>
  );
}

function GroupSwitch({ group, checked, refusal, disabled, onChange }) {
  const { icon: Icon = Shield, description = rightsSummary(group), tint = "bg-blue-3 text-blue-10" } = STARTING_GROUPS[group.key] ?? {};
  const fixed = disabled || Boolean(refusal);
  return (
    <div
      onClick={() => !fixed && onChange(!checked)}
      className={cn(
        "flex select-none items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3 transition-colors",
        fixed ? "cursor-default" : "cursor-pointer hover:bg-muted/40",
      )}
      data-testid={`access-group-${group.key ?? group.id}`}
    >
      {/* The icon tile keeps its size when a long description wraps, so every card's icon and name line up. */}
      <div className="flex min-w-0 items-center gap-3">
        <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", checked ? tint : "bg-muted text-muted-foreground")}>
          <Icon size={18} />
        </div>
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-bold text-foreground">
            {group.name}
            {refusal && (
              <Tooltip content={refusal}>
                <span
                  tabIndex={0}
                  role="img"
                  aria-label={`Locked: ${refusal}`}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex shrink-0 rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <Lock size={13} aria-hidden />
                </span>
              </Tooltip>
            )}
          </p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
        <Switch
          className="data-checked:bg-foreground data-checked:text-background"
          checked={checked}
          onCheckedChange={onChange}
          disabled={fixed}
          aria-label={group.name}
        />
      </div>
    </div>
  );
}
