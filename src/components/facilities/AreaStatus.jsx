import StatusBadge from "@/components/StatusBadge";
import { statusWord } from "@/utils/facilityStatus";
import { STATUS_ICONS } from "./statusIcons";

// Green, neutral or amber; red is for actions (DESIGN.md).
const THEMES = {
  clean: "green",
  not_yet: "mauve",
  needs_cleaning: "amber",
  skipped: "mauve",
  not_due: "mauve",
};

/** An area's status as a word with its icon, never colour alone. */
export default function AreaStatus({ status, past }) {
  const theme = THEMES[status] ?? THEMES.not_yet;
  const Icon = STATUS_ICONS[status] ?? STATUS_ICONS.not_yet;
  return (
    <StatusBadge theme={theme} className="gap-1">
      <Icon size={11} aria-hidden="true" />
      {statusWord(status, { past })}
    </StatusBadge>
  );
}
