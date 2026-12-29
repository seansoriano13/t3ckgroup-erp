import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Link2, Lock, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { openRecordWindow } from "@/utils/recordLink";
import {
  MAX_REFERENCES,
  REFERENCE_KINDS,
  chatReferenceService,
  kindLabel,
  referenceKey,
  referenceStatusText,
  referenceTarget,
} from "@/services/chatReferenceService";
import RecordPickerDialog, { RecordLine } from "./RecordPickerDialog";

const CARD =
  "flex w-full min-w-0 max-w-sm flex-col items-stretch gap-0.5 rounded-lg border border-border bg-card px-3 py-2 text-left text-xs font-normal whitespace-normal text-foreground";
const PRESSABLE =
  "hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring transition-colors";

function CardHead({ kind, status }) {
  return (
    <span className="flex items-center justify-between gap-3 text-label font-semibold text-muted-foreground">
      <span className="uppercase tracking-wider">{kindLabel(kind)}</span>
      {status && <span className="truncate">{status}</span>}
    </span>
  );
}

/** One reference of a sent message. `card` is what the database let this viewer see. */
function ReferenceCard({ reference, card, failed, onRetry, onOpened }) {
  const { kind, id } = reference;
  if (!card || card.state !== "open") {
    const words = !card
      ? failed
        ? "Couldn't load this one."
        : "Loading..."
      : card.state === "gone"
        ? "This record is gone."
        : "You can't open this one";
    return (
      <div className={CARD} data-testid="chat-reference" data-state={card?.state ?? "loading"}>
        <CardHead kind={kind} />
        <span className="flex items-center gap-1.5 text-muted-foreground">
          {card?.state === "no_access" && <Lock size={12} aria-hidden="true" />}
          {words}
          {!card && failed && (
            <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={onRetry}>
              Try again
            </Button>
          )}
        </span>
      </div>
    );
  }

  const body = (
    <>
      <CardHead kind={kind} status={referenceStatusText(card)} />
      <span className="line-clamp-2 break-words font-medium">
        <RecordLine number={card.number} title={card.title} fallback="Untitled" />
      </span>
    </>
  );
  const target = referenceTarget(kind, id);
  const shared = { "data-testid": "chat-reference", "data-state": "open" };
  if (target.window) {
    return (
      <Button
        {...shared}
        type="button"
        variant="ghost"
        className={cn(CARD, PRESSABLE, "h-auto")}
        onClick={(e) => {
          e.stopPropagation();
          openRecordWindow(target.window);
          onOpened?.();
        }}
      >
        {body}
      </Button>
    );
  }
  return (
    <Link {...shared} to={target.to} className={cn(CARD, PRESSABLE)} onClick={(e) => e.stopPropagation()}>
      {body}
    </Link>
  );
}

/** The cards under a message. `cards` comes from `useReferenceCards` for the whole thread. */
export function ReferenceCards({ references, cards, onOpened, className }) {
  if (!references?.length) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {references.map((reference) => {
        const key = referenceKey(reference.kind, reference.id);
        return (
          <ReferenceCard
            key={key}
            reference={reference}
            card={cards.byKey.get(key)}
            failed={cards.isError}
            onRetry={cards.retry}
            onOpened={onOpened}
          />
        );
      })}
    </div>
  );
}

/** "Attach reference", beside Attach file. `references` comes from `useChatReferences`. */
export function AttachReferenceButton({ references, disabled }) {
  const [open, setOpen] = useState(false);
  const taken = new Set(references.items.map((r) => referenceKey(r.kind, r.id)));
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title={`Attach reference (max ${MAX_REFERENCES})`}
        aria-label="Attach reference"
        disabled={disabled || references.full}
        onClick={() => setOpen(true)}
        className="h-auto w-auto text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground disabled:opacity-40"
      >
        <Link2 size={15} />
      </Button>
      {open && (
        <RecordPickerDialog
          open
          onOpenChange={setOpen}
          title="Attach reference"
          description="Pick the record you mean. Only people who can open it see its details."
          kinds={REFERENCE_KINDS}
          search={chatReferenceService.search}
          queryKey="chat-reference-search"
          isTaken={(kind, id) => taken.has(referenceKey(kind, id))}
          onPick={(kind, r) => {
            references.add({ kind, id: r.recordId, number: r.number, title: r.title });
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** Offered only for a pasted address the viewer can open. */
function PasteOffer({ references, onTextChange }) {
  const { offer } = references;
  const query = useQuery({
    queryKey: ["chatReferenceCards", [referenceKey(offer.kind, offer.id)]],
    queryFn: () => chatReferenceService.cards([{ kind: offer.kind, id: offer.id }]),
  });
  const card = query.data?.[0];
  if (card?.state !== "open") return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs" role="status">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {kindLabel(offer.kind)}: <RecordLine number={card.number} title={card.title} fallback="Untitled" />
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={references.full}
        onClick={() => {
          references.add({ kind: offer.kind, id: offer.id, number: card.number, title: card.title });
          onTextChange((text) => text.replace(offer.url, "").trim());
          references.dismissOffer();
        }}
      >
        Attach as reference
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Keep it as a link" onClick={references.dismissOffer}>
        <X size={12} />
      </Button>
    </div>
  );
}

/** Above the message box: what will be sent, and the offer for a pasted address. */
export function PendingReferences({ references, onTextChange, disabled, className }) {
  const { items, offer } = references;
  if (!items.length && !offer) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5 px-1.5", className)}>
      {items.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="References to send">
          {items.map((r) => {
            const key = referenceKey(r.kind, r.id);
            return (
              <li key={key} className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-muted/40 py-0.5 pl-2 pr-0.5 text-xs">
                <span className="truncate">
                  <span className="text-muted-foreground">{kindLabel(r.kind)}: </span>
                  <RecordLine number={r.number} title={r.title} fallback="Untitled" />
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${kindLabel(r.kind)} reference`}
                  disabled={disabled}
                  onClick={() => references.remove(key)}
                >
                  <X size={12} />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {offer && !items.some((r) => referenceKey(r.kind, r.id) === referenceKey(offer.kind, offer.id)) && (
        <PasteOffer key={offer.url} references={references} onTextChange={onTextChange} />
      )}
    </div>
  );
}
