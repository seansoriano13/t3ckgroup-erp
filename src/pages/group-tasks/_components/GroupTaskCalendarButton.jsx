import { Button } from "@/components/ui/button";

/**
 * #1250 (spec #1246): the Group Task window's Calendar button. Add to Calendar opens the Activity form filled
 * in from the Group Task; once a live Activity exists it reads Open in Calendar (even if the type was switched
 * off later); otherwise nothing.
 */

export default function GroupTaskCalendarButton({ action, className }) {
  if (!action) return null;
  const Icon = action.icon;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      title={action.label}
      onClick={action.onSelect}
    >
      <Icon size={14} /> {action.label}
    </Button>
  );
}
