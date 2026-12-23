import { AlertTriangle, CalendarOff, CheckCircle2, Circle, MinusCircle } from "lucide-react";
import StatusBadge from "@/components/StatusBadge";
import { statusWord } from "@/utils/facilityStatus";

// Green, neutral or amber; red is for actions (DESIGN.md).
const LOOKS = {
  clean: { theme: "green", icon: CheckCircle2 },
  not_yet: { theme: "mauve", icon: Circle },
  needs_cleaning: { theme: "amber", icon: AlertTriangle },
  skipped: { theme: "mauve", icon: MinusCircle },
  not_due: { theme: "mauve", icon: CalendarOff },
};

/** An area's status as a word with its icon, never colour alone. */
export default function AreaStatus({ status, past }) {
  const { theme, icon: Icon } = LOOKS[status] ?? LOOKS.not_yet;
  return (
    <StatusBadge theme={theme} className="gap-1">
      <Icon size={11} aria-hidden="true" />
      {statusWord(status, { past })}
    </StatusBadge>
  );
}
