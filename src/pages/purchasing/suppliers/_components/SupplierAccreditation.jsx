import { Link, useLocation } from "react-router";
import { ShieldCheck } from "lucide-react";

import LinerList from "@/components/record/LinerList";
import SectionHeader from "@/components/ui/SectionHeader";
import { ACCREDITATION_STATUS_LABELS, ACCREDITATION_STATUS_THEMES, APPLICANT_KIND_LABELS } from "@/constants/accreditation";
import { formatDateOnly } from "@/utils/formatDate";
import { paperLine } from "@/utils/supplierPage";

const LINK = "underline decoration-border underline-offset-2 hover:decoration-foreground";

/** Their applications, with dates and papers. Files are opened on the Accreditation itself. */
export default function SupplierAccreditation({ applications }) {
  const here = useLocation().pathname;
  return (
    <section className="space-y-3" aria-label="Accreditation">
      <SectionHeader
        title={
          <>
            <ShieldCheck size={16} aria-hidden="true" className="text-muted-foreground" />
            Accreditation
          </>
        }
        description="Papers and dates. It warns only and never stops a purchase."
      />
      <LinerList
        label="Accreditation applications"
        empty="No application you can open."
        rows={applications.map((a) => ({
          key: a.id,
          main: `${APPLICANT_KIND_LABELS[a.kind]} application${a.certificate_number ? ` ${a.certificate_number}` : ""}`,
          mainWrap: true,
          sub: [
            a.submitted_on && `Submitted ${formatDateOnly(a.submitted_on)}`,
            a.approved_on && `Approved ${formatDateOnly(a.approved_on)}`,
            a.valid_until && `Valid until ${formatDateOnly(a.valid_until)}`,
          ]
            .filter(Boolean)
            .join(" · ") || "Not submitted yet",
          subWrap: true,
          badge: { label: ACCREDITATION_STATUS_LABELS[a.status], theme: ACCREDITATION_STATUS_THEMES[a.status] },
          metaBelow: true,
          children: (
            <div className="space-y-3">
              <ul className="divide-y divide-border">
                {a.papers.map((paper) => (
                  <li key={paper.label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5 text-[13px]">
                    <span className="min-w-0 break-words text-foreground">{paper.label}</span>
                    <span className="text-xs text-muted-foreground">{paperLine(paper)}</span>
                  </li>
                ))}
              </ul>
              <Link to={`/purchasing/accreditations/${a.id}`} state={{ returnTo: { path: here } }} className={`text-[13px] ${LINK}`}>
                Open this Accreditation
              </Link>
            </div>
          ),
        }))}
      />
    </section>
  );
}
