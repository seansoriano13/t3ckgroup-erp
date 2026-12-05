import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DetailRow, DetailSection, NotePresets, PersonChip } from "@/components/ui/DetailParts";
import { SlideOverBody, SlideOverFooter } from "@/components/ui/SlideOver";
import { APPROVE_CLASS } from "@/components/ui/approveClass";
import { APPROVAL_STATE } from "@/constants/purchaseRequest";
import { purchaseRequestKeys } from "../../../components/purchase-request/queryKeys";
import { purchaseRequestService } from "../../../services/purchaseRequestService";
import { relativeAge } from "../../../utils/approvalItems.js";
import { NOTE_PRESETS, whyYouSeeThis } from "./approvalUi";

/**
 * Reviewing one Purchase Request as a Request approver (spec #1493), like a leave or an IPAS
 * sign-off: who opened it, what it is for, what is on it, then Decline or Approve. The approver
 * approves the need, not the price, so the items are listed without prices. A decline needs a
 * reason; an approval takes none. `onDecide(item, answer, reason)` records the answer, and
 * `onOpenRequest(item)` opens the whole request window.
 */
export function PurchaseRequestReview({ item, onDecide, onOpenRequest, isSubmitting }) {
  const req = item.source;
  const [reason, setReason] = useState("");
  const needsReason = reason.trim() === "";
  const items = useQuery({
    queryKey: purchaseRequestKeys.items(item.id),
    queryFn: () => purchaseRequestService.listItems(item.id),
  });

  return (
    <>
      <SlideOverBody>
        <PersonChip person={item.person} size="lg" detail="Opened it" />

        <DetailSection title="Request">
          <dl className="divide-y divide-border/70">
            <DetailRow label="Number">{item.ref}</DetailRow>
            <DetailRow label="For">{req.sales_reference ? `${req.sales_reference}${req.project_title ? ` · ${req.project_title}` : ""}` : "Direct request"}</DetailRow>
            <DetailRow label="Waiting">
              <span className={item.isStale ? "font-semibold text-amber-11" : ""}>{relativeAge(item.clockAt).replace(" ago", "")}</span>
            </DetailRow>
          </dl>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => onOpenRequest(item)}>
            Open the request
          </Button>
        </DetailSection>

        <DetailSection title="Items">
          {items.isLoading ? (
            <p className="text-[13px] text-muted-foreground">Loading items…</p>
          ) : items.isError ? (
            <p className="text-[13px] text-muted-foreground">The items could not be loaded. Open the request to see them.</p>
          ) : (items.data ?? []).length === 0 ? (
            <p className="text-[13px] text-muted-foreground">No items yet.</p>
          ) : (
            <ul className="divide-y divide-border/70" aria-label="Items on this request">
              {items.data.map((line) => (
                <li key={line.id} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
                  <span className="min-w-0">
                    <span className="font-medium text-foreground">{line.name}</span>
                    {line.description && <span className="block truncate text-muted-foreground">{line.description}</span>}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {Number(line.quantity)} {line.unit ?? ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DetailSection>

        <p className="rounded-xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <span className="font-semibold text-foreground">Why you’re seeing this. </span>
          {whyYouSeeThis(item)}
        </p>
      </SlideOverBody>

      <SlideOverFooter>
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          aria-label="Reason for declining"
          placeholder="Reason (needed to decline). The Buyer and Requesters will see it."
          className="min-h-0 resize-none bg-card text-[13px] md:text-[13px]"
        />
        <NotePresets presets={NOTE_PRESETS.purchaseRequests} onPick={(q) => setReason((n) => (n ? `${n} ${q}` : q))} />
        <div className="flex gap-2">
          <Button variant="destructive" className="flex-1" disabled={isSubmitting || needsReason} onClick={() => onDecide(item, APPROVAL_STATE.DECLINED, reason.trim())}>
            Decline
          </Button>
          <Button className={`flex-1 ${APPROVE_CLASS}`} disabled={isSubmitting} onClick={() => onDecide(item, APPROVAL_STATE.APPROVED, null)}>
            Approve
          </Button>
        </div>
      </SlideOverFooter>
    </>
  );
}
