import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { leaveWhen, relativeAge } from "../../../utils/approvalItems.js";
import { ApprovalChain, DetailRow, DetailSection, NotePresets, PersonChip } from "@/components/ui/DetailParts";
import { SlideOverBody, SlideOverFooter } from "@/components/ui/SlideOver";
import { NOTE_PRESETS, whyYouSeeThis } from "./approvalUi";
import { APPROVE_CLASS } from "@/components/ui/approveClass";
import WarningLine from "@/components/ui/WarningLine";

/**
 * Reviewing one leave, Offset, overtime or undertime request as its department
 * head. The note is optional either way; `onDecide(item, status, note)` records
 * the head's decision (APPROVED / REJECTED) before HR can act on it.
 */
export function LeaveReview({ item, onDecide, isSubmitting }) {
  const req = item.source;
  const [note, setNote] = useState("");
  // SIL and Offset draw on a balance: "After this" is what the HR list shows as hrs available.
  const afterThis = req.availableHours;
  const hasBalance = afterThis != null && Number.isFinite(afterThis);
  const available = hasBalance ? afterThis + parseFloat(req.requestHours ?? req.hours ?? 0) : null;
  const short = hasBalance && afterThis < 0;

  return (
    <>
      <SlideOverBody>
        <PersonChip person={item.person} size="lg" />

        <DetailSection title="Details">
          <dl className="divide-y divide-border/70">
            <DetailRow label="Type">{item.typeLabel}</DetailRow>
            <DetailRow label="When">{leaveWhen(req)}</DetailRow>
            {item.warning && (
              <WarningLine className="py-2">{item.warning}</WarningLine>
            )}
            <DetailRow label="Reason">{req.reason}</DetailRow>
            {hasBalance && <DetailRow label="Available">{available} hrs</DetailRow>}
            {hasBalance && (
              <DetailRow label="After this">
                <span className={short ? "font-semibold text-red-11" : ""}>
                  {afterThis} hrs{short ? " (short)" : ""}
                </span>
              </DetailRow>
            )}
            <DetailRow label="Waiting">
              <span className={item.isStale ? "font-semibold text-amber-11" : ""}>{relativeAge(item.clockAt).replace(" ago", "")}</span>
            </DetailRow>
          </dl>
        </DetailSection>

        <DetailSection title="Approval chain">
          <ApprovalChain chain={item.chain} />
        </DetailSection>

        <p className="rounded-xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <span className="font-semibold text-foreground">Why you’re seeing this. </span>
          {whyYouSeeThis(item)}
        </p>
      </SlideOverBody>

      <SlideOverFooter>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} aria-label="Note to employee" placeholder="Note to employee (optional)" className="min-h-0 resize-none bg-card text-[13px] md:text-[13px]" />
        <NotePresets presets={NOTE_PRESETS.leaves} onPick={(q) => setNote((n) => (n ? `${n} ${q}` : q))} />
        <div className="flex gap-2">
          <Button variant="destructive" className="flex-1" disabled={isSubmitting} onClick={() => onDecide(item, "REJECTED", note)}>
            Decline
          </Button>
          <Button className={`flex-1 ${APPROVE_CLASS}`} disabled={isSubmitting} onClick={() => onDecide(item, "APPROVED", note)}>
            Approve
          </Button>
        </div>
      </SlideOverFooter>
    </>
  );
}
