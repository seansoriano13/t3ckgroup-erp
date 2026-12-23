import { useQuery } from "@tanstack/react-query";

import AccreditationPapers from "@/components/accreditation/AccreditationPapers";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { useRecordApproval } from "@/components/approval/useRecordApproval";
import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { ACCREDITATION_GROUPS, APPLICANT_KIND_LABELS } from "@/constants/accreditation";
import { accreditationService } from "@/services/accreditationService";

/**
 * The part of the review panel particular to Supplier Accreditation (#1550): the reviewers' verdicts and the papers
 * the approver's yes rests on. The company details are in the application's own window (Open full).
 */
export function AccreditationSlot({ item }) {
  const id = item.recordId;
  const application = useQuery({ queryKey: accreditationKeys.record(id), queryFn: () => accreditationService.get(id) });
  const summary = useQuery({ queryKey: accreditationKeys.summary(id), queryFn: () => accreditationService.reviewSummary(id) });
  const access = useQuery({ queryKey: accreditationKeys.access, queryFn: accreditationService.myAccess });
  const { askedStep } = useRecordApproval("accreditation", id);
  const app = application.data;

  if (application.isLoading) return <p className="text-[13px] text-muted-foreground">Loading the papers…</p>;
  if (!app) return <p className="text-[13px] text-muted-foreground">The papers could not be loaded. Open the application to see them.</p>;

  return (
    <>
      <DetailSection title="Application">
        <dl className="divide-y divide-border/70">
          <DetailRow label="Kind">{APPLICANT_KIND_LABELS[app.kind]}</DetailRow>
        </dl>
      </DetailSection>
      <AccreditationPapers
        applicationId={id}
        status={app.status}
        papers={app.papers}
        summary={new Map((summary.data ?? []).map((s) => [s.paper_id, s]))}
        openGroups={askedStep ? ACCREDITATION_GROUPS.map((g) => g.no) : (access.data?.open ?? [])}
        reviewGroups={[]}
        onChanged={() => {}}
      />
    </>
  );
}
