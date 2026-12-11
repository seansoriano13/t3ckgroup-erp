import { useState } from "react";
import { ExternalLink } from "@/components/ui/external-link";
import { ACTIVITY_TYPE_LABEL, MEETING_TYPE_LABEL, activityWhen, guestList, guestText, safeLink } from "@/services/meetingRequestService";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ApprovalChain, DetailRow, DetailSection, NotePresets, PersonChip } from "@/components/ui/DetailParts";
import { SlideOverBody, SlideOverFooter } from "@/components/ui/SlideOver";
import { APPROVE_CLASS } from "@/components/ui/approveClass";
import { formatManilaDateTime } from "../../../lib/manilaDate.js";
import { NOTE_PRESETS, whyYouSeeThis } from "./approvalUi";
import { SeriesDatesSection } from "./SeriesDatesSection";
import { describeSeries } from "@/utils/activitySeries.js";

const EVENT_LABEL = {
  FILED: "Filed",
  HEAD_APPROVED: "Head approved",
  HEAD_DECLINED: "Head declined",
  HEAD_RETURNED: "Head returned",
  HR_APPROVED: "Approved",
  HR_DECLINED: "Declined",
  HR_RETURNED: "Returned",
  HR_OVERRIDE: "HR skipped the head step",
  EDITED: "Edited",
  RESENT: "Sent again",
  CANCELLED: "Cancelled",
  HR_CANCELLED: "Cancelled by HR",
};

/**
 * Reviewing one Activity (#624). `onDecide(item, decision, note)` with decision
 * APPROVE | DECLINE | RETURN (a note is required for the last two). HR is the only approver (#748).
 */
export function MeetingReview({ item, onDecide, isSubmitting }) {
  const req = item.source;
  const [note, setNote] = useState("");
  const needsNote = note.trim() === "";
  const people = (req.participants ?? []).map((p) => p.employee?.name).filter(Boolean);
  const guests = guestList(req.guests, req.guest_emails);

  return (
    <>
      <SlideOverBody>
        <PersonChip person={item.person} size="lg" />

        <DetailSection title="Activity">
          <dl className="divide-y divide-border/70">
            <DetailRow label="Activity type">{ACTIVITY_TYPE_LABEL[req.activity_type] ?? "Meeting"}</DetailRow>
            {req.meeting_type && <DetailRow label="Meeting type">{MEETING_TYPE_LABEL[req.meeting_type] ?? "Onsite"}</DetailRow>}
            {req.venue?.name && <DetailRow label="Venue">{req.venue.name}</DetailRow>}
            {req.meeting_link && (
              <DetailRow label="Meeting link">
                {safeLink(req.meeting_link) ? (
                  <ExternalLink href={safeLink(req.meeting_link)} className="break-all underline">
                    {req.meeting_link}
                  </ExternalLink>
                ) : (
                  <span className="break-words">{req.meeting_link}</span>
                )}
              </DetailRow>
            )}
            <DetailRow label="When">{activityWhen(req)}</DetailRow>
            {req.series && <DetailRow label="Repeats">{describeSeries(req.series)}</DetailRow>}
            <DetailRow label="First filed">{formatManilaDateTime(item.submittedAt)}</DetailRow>
            <DetailRow label="Lead">{req.facilitator?.name}</DetailRow>
            <DetailRow label="Participants">{people.length ? people.join(", ") : "None"}</DetailRow>
            <DetailRow label="Guests"><span className="break-words">{guests.length ? guests.map(guestText).join(", ") : "None"}</span></DetailRow>
            <DetailRow label="Purpose"><span className="break-words">{req.purpose}</span></DetailRow>
          </dl>
        </DetailSection>

        <SeriesDatesSection requestId={req.id} />

        <DetailSection title="Approval chain">
          <ApprovalChain chain={item.chain} />
        </DetailSection>

        <DetailSection title="History">
          <ul className="space-y-1.5 text-xs text-muted-foreground">
            {(req.events ?? []).map((e) => (
              <li key={e.id}>
                <span className="font-semibold text-foreground">{EVENT_LABEL[e.action] ?? e.action}</span>
                {e.actor?.name ? ` · ${e.actor.name}` : ""} · {formatManilaDateTime(e.created_at)}
                {e.note ? ` · "${e.note}"` : ""}
              </li>
            ))}
          </ul>
        </DetailSection>

        <p className="rounded-xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <span className="font-semibold text-foreground">Why you’re seeing this. </span>
          {whyYouSeeThis(item)}
        </p>
      </SlideOverBody>

      <SlideOverFooter>
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          aria-label="Note to the applicant"
          placeholder="Note (required to decline or return)"
          className="min-h-0 resize-none bg-card text-[13px] md:text-[13px]"
        />
        <NotePresets presets={NOTE_PRESETS.meetings} onPick={(q) => setNote((n) => (n ? `${n} ${q}` : q))} />
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" disabled={isSubmitting || needsNote} onClick={() => onDecide(item, "RETURN", note)}>
            Return
          </Button>
          <Button variant="destructive" className="flex-1" disabled={isSubmitting || needsNote} onClick={() => onDecide(item, "DECLINE", note)}>
            Decline
          </Button>
          <Button className={`flex-1 ${APPROVE_CLASS}`} disabled={isSubmitting} onClick={() => onDecide(item, "APPROVE", note)}>
            Approve
          </Button>
        </div>
      </SlideOverFooter>
    </>
  );
}
