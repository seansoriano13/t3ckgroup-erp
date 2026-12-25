import { cn } from "@/lib/utils";

/**
 * The labelled-field card shared by Input, Textarea and SelectField: a bold
 * caption above the control inside a rounded card. `labelId` / `htmlFor`
 * tie the caption to the control so it is the control's accessible name.
 * `cardRef` is the card itself, for a control that opens a list as wide as it.
 */
export function LabeledCard({
  label,
  labelId,
  htmlFor,
  error,
  disabled,
  className,
  labelClassName,
  cardRef,
  children,
}) {
  return (
    <div
      ref={cardRef}
      className={cn(
        "bg-muted/30 border border-border rounded-xl p-3 flex flex-col group focus-within:border-mauve-7 focus-within:ring-1 has-[:focus-visible]:ring-2 ring-mauve-7 has-[:focus-visible]:ring-ring transition-[color,background-color,border-color,box-shadow,opacity] w-full",
        error &&
          "border-destructive focus-within:border-destructive ring-destructive/20",
        disabled && "opacity-50 pointer-events-none",
        className,
      )}
    >
      <label
        id={labelId}
        htmlFor={htmlFor}
        className={cn(
          "text-label font-bold text-muted-foreground uppercase tracking-widest mb-1 block",
          error && "text-destructive",
          labelClassName,
        )}
      >
        {label}
      </label>
      {children}
      {error && (
        <span role="alert" className="text-label font-bold text-destructive mt-1">
          {error}
        </span>
      )}
    </div>
  );
}
