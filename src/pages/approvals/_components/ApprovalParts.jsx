import StatusBadge from "../../../components/StatusBadge";
import { STATUS_THEME } from "../../../constants/statusTheme";
import { statusOf } from "./approvalUi";

const PILL = {
  pending: ["Pending", "border-blue-7 text-blue-11"],
  approved: ["Approved", "border-green-7 text-green-11"],
  verified: ["Verified", "border-green-7 text-green-11"],
};

/** A StatusBadge-style outline pill: the row's state in one word. */
export function StatusPill({ item }) {
  const state = statusOf(item);
  // Overdue is the shared red StatusBadge, the same as on the HR list.
  if (state === "overdue") return <StatusBadge theme={STATUS_THEME.RED} label="Overdue" />;
  const [label, tone] = PILL[state];
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border bg-card px-2 py-0.5 text-label font-bold uppercase tracking-wider ${tone}`}>
      {label}
    </span>
  );
}

/** Where the request is in its chain, one segment per step, the current one filled. */
export function StageMeter({ chain }) {
  // A queue with no sign-off chain (Purchase Request approval, Transmittal Check by, Bid
  // Decision) has no stage to show; "Complete" would read as if it were already done.
  if (chain.length === 0) return <span className="text-[11px] text-muted-foreground">—</span>;
  const at = chain.findIndex((s) => s.state === "current");
  return (
    <div className="min-w-0">
      <div className="flex gap-0.5" aria-hidden="true">
        {chain.map((s) => (
          <span key={s.label} className={`h-1 w-5 rounded-full ${s.state === "done" ? "bg-mauve-11" : s.state === "current" ? "bg-blue-9" : "bg-mauve-5"}`} />
        ))}
      </div>
      <p className="mt-1 truncate text-[11px] text-muted-foreground">{at >= 0 ? `${at + 1}/${chain.length} · ${chain[at].label}` : "Complete"}</p>
    </div>
  );
}

