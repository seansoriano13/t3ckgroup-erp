import { useQuery } from "@tanstack/react-query";
import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { approvalRecordKey } from "../../../components/approval/approvalKeys";
import { approvalService } from "../../../services/approvalService";
import { MemberEvaluation } from "./GroupTaskApprovalSection.jsx";

/**
 * The part of the review panel particular to Group Tasks (#1522): what it is, its brief, and each member's work and
 * rating, so HR sees what it verifies (#1526). The steps, who answered and why come from the shared panel. The
 * Evaluator rates in the Group Task's own window (use Open full above).
 */
export function GroupTaskSlot({ item }) {
  const ratings = useQuery({
    queryKey: [...approvalRecordKey("group_task", item.recordId), "ratings"],
    queryFn: () => approvalService.groupTaskRatings(item.recordId),
  });
  const members = ratings.data?.members ?? [];
  const graded = members.filter((m) => m.grade != null);
  const average = graded.length ? (graded.reduce((sum, m) => sum + Number(m.grade), 0) / graded.length).toFixed(1) : null;

  return (
    <>
      <DetailSection title="Group Task">
        <dl className="divide-y divide-border/70">
          <DetailRow label="Group Task">
            <span className="break-words">{item.title}</span>
          </DetailRow>
          {ratings.isSuccess && <DetailRow label="Members">{members.length}</DetailRow>}
          {average && (
            <DetailRow label="Average grade">
              <span className="font-mono tabular-nums">{average} / 5</span>
            </DetailRow>
          )}
          {item.stepKey === "rate" && <DetailRow label="To do">Rate every member in the Group Task window (Open full).</DetailRow>}
        </dl>
      </DetailSection>

      {ratings.data?.description && (
        <DetailSection title="Brief">
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">{ratings.data.description}</p>
        </DetailSection>
      )}

      <DetailSection title={ratings.isSuccess ? `Member evaluations · ${members.length}` : "Member evaluations"}>
        {ratings.isLoading ? (
          <p className="text-[13px] text-muted-foreground">Loading the members…</p>
        ) : ratings.isError ? (
          <p className="text-[13px] text-muted-foreground">The members could not be loaded. Open the Group Task to see them.</p>
        ) : members.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">No members yet.</p>
        ) : (
          <ul className="space-y-2" aria-label="Member evaluations">
            {members.map((m) => (
              <MemberEvaluation key={m.id} member={{ ...m, employee: { name: m.name } }} />
            ))}
          </ul>
        )}
      </DetailSection>
    </>
  );
}
