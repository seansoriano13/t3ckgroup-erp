import { AlertTriangle, CalendarOff, CheckCircle2, Circle, MinusCircle } from "lucide-react";

/** Each status's icon, the same in the list and on the map. */
export const STATUS_ICONS = {
  clean: CheckCircle2,
  not_yet: Circle,
  needs_cleaning: AlertTriangle,
  skipped: MinusCircle,
  not_due: CalendarOff,
};
