import { Link } from "react-router";
import { Megaphone } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useMemosToSign } from "../../hooks/useMemosToSign";
import { buttonVariants } from "../ui/button";

/**
 * Spec #1580 / #1585. While a Memo this person must sign is pinned: a banner with the newest Memo's
 * number and subject, "+N more", and "Read and sign". It has no close button. After the pin ends, a
 * slim one-line reminder stays until they sign. Nothing to sign: nothing shows. It sits where the
 * issued-password banner sits (the layout hides both on full-bleed pages).
 */
export default function MemoBanner() {
  const { user } = useAuth();
  const { pinned, ended } = useMemosToSign(user);

  if (pinned.length > 0) {
    const [newest, ...others] = pinned;
    return (
      <div
        role="region"
        aria-label="Memo to sign"
        className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-6 bg-amber-2 px-4 py-3 text-amber-11"
      >
        <Megaphone size={16} className="shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-48 text-xs font-bold">
          <span className="font-mono">{newest.number}</span>
          {" · "}
          {newest.version?.subject}
          {others.length > 0 && <span className="ml-2 font-semibold">+{others.length} more</span>}
        </p>
        <Link to={`/memos?record=${newest.id}`} className={buttonVariants({ size: "sm", className: "shrink-0" })}>
          Read and sign
        </Link>
      </div>
    );
  }

  if (ended.length > 0) {
    return (
      <p
        role="status"
        className="mb-4 flex flex-wrap items-center gap-x-2 rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-xs font-medium text-muted-foreground"
      >
        <span>
          You have {ended.length} {ended.length === 1 ? "Memo" : "Memos"} to sign
        </span>
        <span aria-hidden="true">·</span>
        <Link to="/memos?filter=to-sign" className="font-semibold text-foreground underline underline-offset-2">
          Open Memos
        </Link>
      </p>
    );
  }

  return null;
}
