import Spinner from "@/components/ui/Spinner";

/**
 * The one page/section loading state: spinner plus a sentence-case "Loading X…".
 * Pass the noun ("task approvals"), not the sentence.
 *
 * Stays in the page for screen readers from the start, but is invisible for the
 * first 200ms and then fades in over 150ms, so fast loads show no spinner flash.
 * (animation-fill-mode: both keeps it at opacity 0 during the delay.)
 */
export default function PageLoading({ label = "", className = "" }) {
  const text = label ? `Loading ${label}…` : "Loading…";
  return (
    <div
      role="status"
      style={{ animationDelay: "200ms" }}
      className={`flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground animate-in fade-in duration-150 fill-mode-both ${className}`}
    >
      <Spinner size="md" />
      <p className="text-sm font-medium">{text}</p>
    </div>
  );
}
