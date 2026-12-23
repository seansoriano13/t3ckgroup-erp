import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import PaperRow from "@/components/accreditation/AccreditationPaperRow";
import { ACCREDITATION_GROUPS } from "@/constants/accreditation";
import { accreditationService as service } from "@/services/accreditationService";

/** Statuses in which a paper is still being checked (the database refuses the rest). */
const OPEN_FOR_VERDICT = ["submitted", "under_review"];
const OPEN_FOR_EXPIRY = ["submitted", "under_review", "returned"];

/**
 * The application's papers in their three groups, with each paper's verdict. A group this person may
 * not open shows no file name (the database returns none); `summary` still says how it was answered.
 */
export default function AccreditationPapers({ applicationId, status, papers, summary, openGroups, reviewGroups, onChanged }) {
  const [error, setError] = useState(null);
  const run = useMutation({
    mutationFn: (action) => action(),
    onMutate: () => setError(null),
    onSuccess: onChanged,
    onError: (e) => {
      setError(e.message);
      onChanged();
    },
  });
  const openFile = async (path) => {
    setError(null);
    try {
      window.open(await service.openUrl(path), "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm font-semibold text-destructive">
          {error}
        </p>
      )}
      {ACCREDITATION_GROUPS.map((group) => {
        const inGroup = papers.filter((p) => p.group_no === group.no);
        if (inGroup.length === 0) return null;
        const mayReview = reviewGroups.includes(group.no);
        const sent = inGroup.filter((p) => !p.staff_only && (p.file || summary.get(p.id)?.has_file));
        const checked = sent.filter((p) => p.file?.verdict ?? summary.get(p.id)?.verdict).length;
        return (
          <section key={group.no} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="text-sm font-bold text-foreground">{group.label}</h3>
              {sent.length > 0 && status !== "draft" && (
                <p className="text-xs tabular-nums text-muted-foreground">{`${checked} of ${sent.length} checked`}</p>
              )}
            </div>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {inGroup.map((paper) => (
                <PaperRow
                  key={paper.id}
                  paper={paper}
                  answer={summary.get(paper.id)}
                  mayOpen={openGroups.includes(group.no)}
                  mayVerdict={mayReview && !paper.staff_only && OPEN_FOR_VERDICT.includes(status)}
                  mayDate={mayReview && !paper.staff_only && OPEN_FOR_EXPIRY.includes(status)}
                  mayStaff={mayReview && paper.staff_only && status !== "rejected"}
                  busy={run.isPending}
                  onOpen={openFile}
                  onApprove={() => run.mutate(() => service.setVerdict(paper.file.id, "ok"))}
                  onDecline={(remarks, onSuccess) => run.mutate(() => service.setVerdict(paper.file.id, "needs_fix", remarks), { onSuccess })}
                  onExpiry={(date) => run.mutate(() => service.setExpiry(paper.file.id, date))}
                  onUpload={(file) => run.mutate(() => service.uploadStaffFile(applicationId, paper.id, file))}
                  onResult={(result) => run.mutate(() => service.setResult(paper.id, result))}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
