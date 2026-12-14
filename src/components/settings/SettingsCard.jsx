import { cn } from "@/lib/utils";

/**
 * The one Settings section card (#1346, spec #1344): the `xl` corner and the grey header bar of
 * "App preferences", with a title, an optional short line and an optional action on the right. The body
 * brings its own padding. It does not clip, so pickers and cell hints can leave it; a card whose rows
 * tint to the edge passes `overflow-hidden`.
 */
export default function SettingsCard({ title, description, action, className, children, ...props }) {
  return (
    <section className={cn("rounded-xl border border-border bg-card shadow-sm", className)} {...props}>
      {/* With a description, the button moves under it when there is no room beside it,
          so a phone does not squeeze the description into a narrow column. */}
      <header
        className={cn(
          "flex items-center justify-between gap-3 rounded-t-[calc(var(--radius-xl)-1px)] border-b border-border bg-muted/30 px-5 py-4",
          description && action && "flex-wrap",
        )}
      >
        <div className={cn("min-w-0", description && action && "min-w-[min(100%,18rem)] flex-1")}>
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  );
}
