import ModalShell from "@/components/ui/ModalShell";
import { Button } from "../ui/button";
import Spinner from "@/components/ui/Spinner";

/**
 * A reusable modal wrapper for HR management forms (Employees, Categories, etc.), on ModalShell
 * compact: the house window, with the title and subtitle as its breadcrumb, a scrolling body and
 * the gray footer. The form inside carries `formId`; the footer's submit button points at it.
 */
export default function HRFormModal({
  isOpen,
  onClose,
  title,
  subtitle,
  icon: Icon,
  iconColor = "text-mauve-9",
  /** Short text (1-3 chars) for the header chip instead of an icon — e.g. "OPP". */
  badge,
  formId,
  isPending,
  submitLabel = "Save changes",
  children,
}) {
  return (
    <ModalShell
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
      size="compact"
      layer="record"
      badge={badge ? badge.toUpperCase() : Icon ? <Icon size={11} strokeWidth={2.5} /> : null}
      badgeClassName={badge ? "min-w-[18px] w-auto px-1 bg-primary text-primary-foreground" : `bg-primary/10 ${iconColor}`}
      crumbs={[title, subtitle].filter(Boolean)}
      title={title}
      escLabel="to close"
      bodyClassName="py-5"
      actions={
        <Button type="submit" form={formId} disabled={isPending} className="gap-2">
          {isPending ? <Spinner size="sm" /> : null}
          {isPending ? "Saving..." : submitLabel}
        </Button>
      }
    >
      {children}
    </ModalShell>
  );
}
