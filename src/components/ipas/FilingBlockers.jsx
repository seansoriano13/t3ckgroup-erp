import { CircleAlert } from "lucide-react";

function Notice({ testId, title, lead, phrases, className }) {
  if (phrases.length === 0) return null;
  return (
    <div
      role="alert"
      data-testid={testId}
      className={`rounded-xl border border-red-7 bg-red-3/40 p-3 text-[13px] text-red-11 ${className}`}
    >
      <p className="flex items-center gap-1.5 font-semibold">
        <CircleAlert size={15} aria-hidden="true" />
        {title}
      </p>
      <ul className="mt-1.5 space-y-0.5 text-xs">
        {phrases.map((phrase) => (
          <li key={phrase}>
            {lead}: {phrase}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Names each payment and each ask Filing waits on, one notice for each kind (nothing when none). */
export function FilingBlockersNotice({ blockers, className = "" }) {
  return (
    <>
      <Notice
        testId="ipas-filing-waiting-pesos"
        title={<>Filing waits for the pesos. Fill in &ldquo;Pesos taken from the bank&rdquo; first.</>}
        lead="Still blank"
        phrases={blockers.payments}
        className={className}
      />
      <Notice
        testId="ipas-filing-open-asks"
        title="Filing waits for the open asks. Pay or withdraw them first."
        lead="Still open"
        phrases={blockers.asks}
        className={className}
      />
    </>
  );
}
