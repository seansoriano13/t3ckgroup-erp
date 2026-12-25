import { manilaDayOf } from "@/lib/manilaDate.js";
import { CONFIRMATION_STEP, formatContractDate } from "./commissionView";

/** Every step of one person's Received Confirmation: who, when, and the note where it is served. */
export default function ConfirmationHistory({ history }) {
  if (!history?.length) return null;
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {history.map((step) => (
        <p key={`${step.action}-${step.at}`}>
          {formatContractDate(manilaDayOf(step.at))} · {step.by?.name ?? "System"} · {CONFIRMATION_STEP[step.action]}
          {step.note && `: ${step.note}`}
        </p>
      ))}
    </div>
  );
}
