import { Link } from "react-router";
import { Megaphone } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useMemosToSign } from "../../hooks/useMemosToSign";
import { cn } from "../../lib/utils";
import { buttonVariants } from "../ui/button";

const BAR = "mb-4 flex items-center gap-3 rounded-xl border border-border bg-card py-2 pr-2 pl-4";

/**
 * Spec #1580 / #1585. While a Memo this person must sign is pinned: one slim bar with the newest Memo's
 * subject and number, "+N more", and "Read and sign". It has no close button. After the pin ends, the same
 * bar counts what is left, until they sign. Nothing to sign: nothing shows. It sits where the
 * issued-password banner sits (the layout hides both on full-bleed pages).
 */
export default function MemoBanner() {
  const { user } = useAuth();
  const { pinned, ended } = useMemosToSign(user);

  if (pinned.length > 0) {
    const [newest, ...others] = pinned;
    return (
      <div role="region" aria-label="Memo to sign" className={BAR}>
        <Megaphone size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <p className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
          <span className="truncate text-sm font-semibold text-foreground">{newest.version?.subject}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            <span className="font-mono">{newest.number}</span>
            {others.length > 0 && <span> · +{others.length} more</span>}
          </span>
        </p>
        <Link to={`/memos?record=${newest.id}`} className={cn(buttonVariants({ variant: "primary" }))}>
          Read and sign
        </Link>
      </div>
    );
  }

  if (ended.length > 0) {
    return (
      <div role="status" className={BAR}>
        <Megaphone size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm font-medium text-foreground">
          You have {ended.length} {ended.length === 1 ? "Memo" : "Memos"} to sign
        </p>
        <Link to="/memos?filter=to-sign" className={cn(buttonVariants({ variant: "outline" }))}>
          Open Memos
        </Link>
      </div>
    );
  }

  return null;
}
