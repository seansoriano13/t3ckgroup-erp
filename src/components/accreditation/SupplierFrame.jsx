import { Lock } from "lucide-react";

import StatusBadge from "@/components/StatusBadge";
import { Image } from "@/components/ui/image";
import { ACCREDITATION_STATUS_LABELS, ACCREDITATION_STATUS_THEMES, APPLICANT_KIND_LABELS } from "@/constants/accreditation";
import { cn } from "@/lib/utils";

// As printed on the company website.
const COMPANY = {
  address: "No. 8 Lt. Amb. F. Neri Ave., Blue Mountain Subd., Sta. Cruz, Antipolo City",
  phone: "(02) 8636 2892",
  email: "informe@t3ckgroup.com",
};

const STEPS = ["Fill in", "Submitted", "Review", "Approval", "Approved"];
const STEP_OF = { draft: 0, submitted: 1, under_review: 2, returned: 2, for_approval: 3, approved: 4 };

const Wordmark = ({ className }) => (
  <span className={cn("font-brand tracking-tight", className)}>
    <span className="text-(--red-9)">T3CK</span>GROUP
  </span>
);

/** Where the application stands, as a parcel is tracked. Rejected and Expired are off this road. */
function Tracker({ status }) {
  const at = STEP_OF[status];
  if (at === undefined) return null;
  return (
    <ol aria-label="Progress" className="grid grid-cols-5 gap-1.5 sm:gap-3">
      {STEPS.map((step, i) => (
        <li
          key={step}
          aria-current={i === at ? "step" : undefined}
          className={cn(
            "border-t-[3px] pt-2 text-[11px] sm:text-[13px]",
            i < at && "border-white font-medium text-white",
            i === at && cn("font-bold text-white", status === "approved" ? "border-(--green-9)" : "border-(--red-9)"),
            i > at && "border-white/25 font-medium text-white/65",
          )}
        >
          {step}
        </li>
      ))}
    </ol>
  );
}

/**
 * The public supplier page's frame, in the company website's look: near-black, the hero photo, Russo One
 * and square corners. The header and footer are dark in both themes; the form between them is not.
 */
export default function SupplierFrame({ application, intro, children }) {
  return (
    <main className="flex h-dvh flex-col overflow-y-auto bg-background">
      <header className="relative isolate shrink-0 overflow-hidden bg-black text-white">
        <div aria-hidden className="absolute inset-0 -z-10 bg-[url('/accreditation-masthead.webp')] bg-cover bg-[position:78%_20%] sm:bg-[position:50%_22%]" />
        <div aria-hidden className="absolute inset-0 -z-10 bg-linear-to-r from-black via-black/75 to-black/25 max-sm:to-black/55" />
        <div className="mx-auto max-w-5xl px-4 pt-5 sm:px-8 sm:pt-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Image src="/tg-logo.svg" alt="" className="h-8 w-auto sm:h-9" />
              <Wordmark className="text-lg sm:text-xl" />
            </div>
            {application && <p className="text-right text-xs font-semibold text-white/85 sm:text-sm">Supplier Accreditation</p>}
          </div>
          <div className="space-y-3 pt-10 pb-8 sm:pt-14 sm:pb-10">
            <h1 className="max-w-[24ch] font-brand text-2xl leading-tight text-balance break-words uppercase sm:text-4xl">
              {application ? application.company_name : "Supplier Accreditation"}
            </h1>
            {application && (
              <div className="flex flex-wrap items-center gap-2.5 text-sm font-medium text-white/85">
                <StatusBadge label={ACCREDITATION_STATUS_LABELS[application.status]} theme={ACCREDITATION_STATUS_THEMES[application.status]} />
                <span>{APPLICANT_KIND_LABELS[application.kind]}</span>
              </div>
            )}
            {intro && <p className="max-w-[58ch] text-sm leading-relaxed text-white/90 sm:text-[15px]">{intro}</p>}
          </div>
        </div>
        {STEP_OF[application?.status] !== undefined && (
          <div className="bg-black/70">
            <div className="mx-auto max-w-5xl px-4 pb-4 sm:px-8">
              <Tracker status={application.status} />
            </div>
          </div>
        )}
      </header>

      <div className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-8 sm:py-10">{children}</div>

      <footer className="shrink-0 bg-black text-white">
        <div className="mx-auto grid max-w-5xl gap-6 px-4 py-8 text-[13px] leading-relaxed text-white/75 sm:grid-cols-2 sm:px-8">
          <div className="space-y-1">
            <Wordmark className="text-base text-white" />
            <p>{COMPANY.address}</p>
            <p>
              {COMPANY.phone} · {COMPANY.email}
            </p>
          </div>
          <p className="flex gap-2.5">
            <Lock aria-hidden size={15} className="mt-0.5 shrink-0" />
            <span className="max-w-[48ch]">
              This page is for your company only. Anyone who has the link can open it, so share it only with the people
              preparing your papers.
            </span>
          </p>
        </div>
      </footer>
    </main>
  );
}
