import { useState } from "react";
import SupplierName from "@/components/supplier/SupplierName";
import { useMutation, useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import LinerList from "@/components/record/LinerList";
import ModalShell from "@/components/ui/ModalShell";
import QueryError from "@/components/ui/QueryError";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import Spinner from "@/components/ui/Spinner";
import { warningToast } from "@/components/ui/CustomToast";
import { purchaseRequestService } from "../../services/purchaseRequestService";
import { ITEM_STATUS, ITEM_STATUS_LABELS } from "../../constants/purchaseRequest";
import { p0Facts, statusFromP0 } from "../../../supabase/functions/_shared/p0Suggestions.ts";
import { p0Reference } from "../../utils/requestedItem";
import {
  PO_NUMBER_HINT,
  PO_VERIFICATION,
  PO_VERIFICATION_LABELS,
  isValidPoNumber,
  normalizePoNumber,
} from "../../constants/procurement";
import { refusal, useRefreshRequest } from "./requestHooks";
import { purchaseRequestKeys } from "./queryKeys";
import { OVER_REQUEST_MODAL } from "./stacking";
import { AttachToOthers } from "./AttachToOthers";
import { showAttachFollowUp } from "./attachFollowUp";
import { useBuyAnyway } from "./useBuyAnyway";
import IpasMessage from "./IpasMessage";

/**
 * Tells the buyer how their PO number was checked (#548): a success toast, or,
 * when Odoo didn't answer, a warning that the PO was saved without being checked.
 */
function toastPoVerdict(message, updated) {
  if (updated?.po_verification === PO_VERIFICATION.PENDING) {
    warningToast(`${message} Saved without being checked.`);
  } else toast.success(message);
}

/** What the line becomes when this P0 is attached, in the screen's words. */
function outcomeOf(p0, productId) {
  const facts = p0Facts(p0, productId);
  if (!facts) return "Cancelled in Odoo";
  const status = statusFromP0(facts);
  return status === "to_purchase" ? "RFQ: the line stays To purchase" : `The line becomes ${ITEM_STATUS_LABELS[status]}`;
}

/** A P0's rows, one per line. This item's own line goes first and is tinted; other lines keep their order. More than five rows show five and a "Show all" link. */
const P0_ROWS_SHOWN = 5;
function P0Lines({ lines, productId }) {
  const [showAll, setShowAll] = useState(false);
  const ordered = [...lines.filter((l) => l.product_id === productId), ...lines.filter((l) => l.product_id !== productId)];
  const shown = showAll ? ordered : ordered.slice(0, P0_ROWS_SHOWN);
  return (
    <div className="space-y-1">
      <ul className="divide-y divide-border">
        {shown.map((line, index) => {
          const mine = line.product_id === productId;
          return (
            <li key={line.id ?? index} data-testid="p0-line" className={`flex items-baseline justify-between gap-3 py-1.5 text-[13px] ${mine ? "-mx-1 rounded bg-primary/10 px-1" : ""}`}>
              <span className={mine ? "font-semibold text-foreground" : "text-foreground"}>
                {line.product_name || `Product ${line.product_id}`}
                {mine && <span className="ml-2 text-xs text-muted-foreground">This item</span>}
              </span>
              <span className="shrink-0 font-mono text-xs text-foreground">{line.quantity}</span>
            </li>
          );
        })}
      </ul>
      {!showAll && lines.length > P0_ROWS_SHOWN && (
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setShowAll(true)}>
          Show all {lines.length}
        </Button>
      )}
    </div>
  );
}

/** One P0 from Odoo as a LinerList row; choosing it selects it, and the dialog confirms once. */
function p0Row({ p0, productId, chosen, onChoose }) {
  return {
    key: p0.name,
    testId: "p0-suggestion",
    main: p0.name,
    sub: [p0.supplier, outcomeOf(p0, productId)].filter(Boolean).join(" · "),
    subWrap: true,
    defaultOpen: true,
    // The name's link sits in the body: the row's first line is its open and close button.
    children:
      p0.lines.length || p0.supplier_id ? (
        <div className="space-y-2">
          {p0.supplier_id && (
            <p className="text-[13px]">
              <SupplierName supplierId={p0.supplier_id} name={p0.supplier} from="the request" />
            </p>
          )}
          {p0.lines.length > 0 && <P0Lines lines={p0.lines} productId={productId} />}
        </div>
      ) : undefined,
    actions: (
      <Button
        type="button"
        size="sm"
        variant={chosen === p0.name ? "secondary" : "outline"}
        aria-pressed={chosen === p0.name}
        aria-label={`Choose ${p0.name}`}
        onClick={() => onChoose(p0.name)}
      >
        {chosen === p0.name ? "Chosen" : "Choose"}
      </Button>
    ),
  };
}

/**
 * Issue #684 — Attach P0 (Purchasing). Lists the P0s in Odoo whose Source Document names this
 * request's S0 (a Direct request: its PR number): those with the line's own Odoo product first,
 * then the other P0s that name it, then a field to type a number. Purchasing confirms once.
 * The server reads the P0 and sets the line from it, so the screen only names the P0.
 */
export function AttachP0Dialog({ open, onOpenChange, item, request }) {
  const requestId = request?.id;
  const refresh = useRefreshRequest(requestId);
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState("");
  // #724: set when the server says buying has not opened for this SOR; the buyer may Order early with a reason.
  const [notOpen, setNotOpen] = useState(null);
  const [earlyReason, setEarlyReason] = useState("");
  // #788: a refusal is also written inside the dialog, where the person clicked.
  const [refused, setRefused] = useState("");
  // #809: set after a successful attach when the server offers other items this P0 covers.
  const [followUp, setFollowUp] = useState(null);
  const reference = p0Reference(request);
  const productId = item.odoo_product_id ?? null;
  const buyAnyway = useBuyAnyway(requestId);

  const suggestions = useQuery({
    queryKey: purchaseRequestKeys.p0Suggestions(requestId, item.id),
    queryFn: () => purchaseRequestService.suggestP0s({ reference, productId }),
    enabled: open && !!reference,
    retry: false,
  });

  const typedPo = normalizePoNumber(typed);
  const typedInvalid = !!typedPo && !isValidPoNumber(typedPo);
  const chosen = typedPo && !typedInvalid ? typedPo : picked;

  const close = () => {
    setTyped("");
    setPicked("");
    setNotOpen(null);
    setEarlyReason("");
    setRefused("");
    setFollowUp(null);
    onOpenChange(false);
  };

  const attachMutation = useMutation({
    mutationFn: () =>
      purchaseRequestService.attachP0(
        item.id,
        chosen,
        notOpen ? { orderEarly: true, orderEarlyReason: earlyReason.trim() } : undefined,
      ),
    onSuccess: (updated) => {
      toast.success(
        updated?.status === ITEM_STATUS.TO_PURCHASE
          ? `${item.name}: RFQ ${updated.po_number} attached; still To purchase.`
          : `${item.name}: ${updated?.po_number} attached; ${ITEM_STATUS_LABELS[updated?.status] || updated?.status}.`,
      );
      // #798 review (Story 16): the P0 has no row for this item's product, so it may be the wrong P0.
      if (updated?.warning) warningToast(updated.warning, 15000);
      // #730: the IPAS follows the attach; say what happened to it (raised, SOR added, filed, or Odoo silent).
      const ipas = updated?.ipas;
      if (ipas?.message && ipas.result !== "not_project") {
        const named = <IpasMessage message={ipas.message} ipasId={ipas.ipas_id} ipasNumber={ipas.ipas_number} plainAnchor />;
        if (ipas.result === "created" || ipas.result === "sor_added" || ipas.result === "already_named") toast.success(named);
        else if (ipas.result === "filed") {
          // A37: the P0 is on a Filed IPAS, so this line will not be received into it. Say so plainly, and stay longer.
          warningToast(<>{named} This line will not be received into that IPAS. Raise a new IPAS if it needs one.</>, 15000);
        } else warningToast(ipas.message);
      }
      // #809: the other items this P0 covers are offered before the window closes. #811: so are open
      // items with no Odoo product, on their own.
      if (updated?.offer?.offered?.length || updated?.offer?.unticked?.length || updated?.offer?.noOdooProduct?.length) {
        const step = { requestId, offer: updated.offer, poNumber: chosen, orderEarly: !!notOpen, earlyReason: earlyReason.trim() };
        // The list's host keeps the step open however the row changes; a dialog with no list around it keeps it itself.
        if (showAttachFollowUp(step)) close();
        else setFollowUp(step);
        return;
      }
      close();
    },
    onMutate: () => setRefused(""),
    onError: (error) => {
      if (error?.code === "buying_not_open") setNotOpen(refusal(error));
      else {
        setRefused(refusal(error));
        toast.error(refusal(error));
      }
    },
    onSettled: refresh,
  });
  const busy = attachMutation.isPending;
  const earlyMissing = !!notOpen && !earlyReason.trim();
  const rowsOf = (list) => list.map((p0) => p0Row({ p0, productId, chosen: picked, onChoose: (name) => { setTyped(""); setPicked(name); } }));

  if (followUp) {
    return (
      <AttachToOthers
        open={open}
        onClose={close}
        requestId={requestId}
        poNumber={followUp.poNumber}
        offer={followUp.offer}
        orderEarly={followUp.orderEarly}
        earlyReason={followUp.earlyReason}
      />
    );
  }

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      layer={OVER_REQUEST_MODAL}
      crumbs={["Purchase Requests", "Attach P0"]}
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen && !busy && !earlyMissing) buyAnyway.guard(() => attachMutation.mutate());
      }}
      actions={
        <Button type="submit" disabled={!chosen || busy || earlyMissing}>
          {busy && <Spinner size="sm" />}
          {chosen ? `${notOpen ? "Order early and attach" : "Attach"} ${chosen}` : "Attach P0"}
        </Button>
      }
    >
      {buyAnyway.dialog}
      <p className="text-sm text-muted-foreground">
        {item.name}. An RFQ keeps the line at To purchase. A confirmed P0 makes it Purchased.
      </p>
      {reference ? (
        suggestions.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : suggestions.isError ? (
          <QueryError title={suggestions.error?.message || "Couldn't read the P0s from Odoo."} onRetry={suggestions.refetch} />
        ) : (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">Suggested from Odoo</h3>
              <p className="text-xs text-muted-foreground">Their Source Document names {reference} and they list the same product.</p>
              <LinerList label="Suggested P0s" rows={rowsOf(suggestions.data.suggested)} empty="No P0 in Odoo lists this product yet." />
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">Other P0s that name {reference}</h3>
              <p className="text-xs text-muted-foreground">Different products. The line will say what was bought instead.</p>
              <LinerList label="Other P0s" rows={rowsOf(suggestions.data.others)} empty="No other P0s name it." />
            </section>
          </>
        )
      ) : (
        <p className="text-xs text-muted-foreground">This request has no S0 or PR number to search Odoo by. Type the P0 number below.</p>
      )}
      {notOpen && (
        <section className="space-y-2" data-testid="order-early">
          <p className="text-sm text-destructive">{notOpen}</p>
          <FieldBox label="Order early: why now?" bare>
            <Textarea
              value={earlyReason}
              onChange={(e) => setEarlyReason(e.target.value)}
              rows={2}
              placeholder="The Deal Owner is told this reason"
            />
          </FieldBox>
        </section>
      )}
      {refused && (
        <p className="text-sm font-semibold text-destructive" role="alert" data-testid="attach-refusal">
          {refused}
        </p>
      )}
      <div className="space-y-1.5">
        <FieldBox label="Or type a P0 number" bare>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="P01234" />
        </FieldBox>
        <p className={`pl-1 text-xs ${typedInvalid ? "text-destructive" : "text-muted-foreground"}`}>
          {typedInvalid ? PO_NUMBER_HINT : "The number is checked against Odoo."}
        </p>
      </div>
    </ModalShell>
  );
}

/**
 * Issue #549 — correcting the PO number on an Purchased item. The new number is
 * checked against Odoo like the first; P0 lines picked on the old PO are cleared.
 */
export function CorrectPoDialog({ open, onOpenChange, item, requestId }) {
  const refresh = useRefreshRequest(requestId);
  const [poNumber, setPoNumber] = useState("");
  const po = normalizePoNumber(poNumber);
  const invalid = !po || !isValidPoNumber(po);

  const close = () => {
    setPoNumber("");
    onOpenChange(false);
  };

  const correctMutation = useMutation({
    mutationFn: () => purchaseRequestService.correctPo(item.id, po),
    onSuccess: (updated) => {
      toastPoVerdict(
        `${item.name}: P0 ${updated?.po_number}: ${PO_VERIFICATION_LABELS[updated?.po_verification] || updated?.po_verification}.`,
        updated,
      );
      close();
    },
    onError: (error) => toast.error(refusal(error)),
    onSettled: refresh,
  });
  const busy = correctMutation.isPending;

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      layer={OVER_REQUEST_MODAL}
      crumbs={["Purchase Requests", "Correct PO"]}
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && !busy) correctMutation.mutate();
      }}
      actions={
        <Button type="submit" disabled={invalid || busy}>
          {busy && <Spinner size="sm" />}
          Check PO and correct
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        {item.name}{item.po_number ? `, now on P0 ${item.po_number}` : ", with no P0 yet"}. The new number is checked against Odoo, and any P0 line picked on the old P0 is cleared.
      </p>
      <div className="space-y-1.5">
        <FieldBox label="New PO number" bare>
          <Input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} placeholder="P01234" autoFocus />
        </FieldBox>
        <p className={`pl-1 text-xs ${poNumber && invalid ? "text-destructive" : "text-muted-foreground"}`}>
          {PO_NUMBER_HINT}
        </p>
      </div>
    </ModalShell>
  );
}

/**
 * Issue #312 — picking the Odoo P0 line(s) an Purchased item is bought on, from
 * the lines its PO has on the IPAS stored Odoo copy (`lines`: `{ line_id, product_name,
 * quantity }` rows, #804). The caller only offers this when there are lines; the database
 * refuses any other.
 */
export function PickPoLinesDialog({ open, onOpenChange, item, requestId, lines }) {
  const refresh = useRefreshRequest(requestId);
  const [picked, setPicked] = useState(() => new Set(item.odoo_po_line_ids || []));

  const toggle = (id, on) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const pickMutation = useMutation({
    mutationFn: (ids) => purchaseRequestService.pickPoLines(item.id, ids),
    onSuccess: () => {
      toast.success(`${item.name}: P0 line picked.`);
      onOpenChange(false);
    },
    onError: (error) => toast.error(refusal(error)),
    onSettled: refresh,
  });

  const lineIds = lines.map((line) => line.line_id);
  const pickedIds = lineIds.filter((id) => picked.has(id));

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      layer={OVER_REQUEST_MODAL}
      crumbs={["Purchase Requests", "Pick the P0 line"]}
      actions={
        <Button
         
          disabled={pickedIds.length === 0 || pickMutation.isPending}
          onClick={() => pickMutation.mutate(pickedIds)}
        >
          {pickMutation.isPending && <Spinner size="sm" />}
          {pickedIds.length > 1 ? `Pick ${pickedIds.length} lines` : "Pick line"}
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        {item.name}, on P0 {item.po_number}. The lines are from the P0&apos;s IPAS copy of Odoo.
      </p>
      <ul className="divide-y divide-border">
          {lines.map((line) => (
            <li key={line.line_id} className="py-2.5">
              <FieldBox inline className="gap-3">
                <Checkbox checked={picked.has(line.line_id)} onCheckedChange={(on) => toggle(line.line_id, on)} />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                  {line.product_name || "No product name"}
                </span>
                <span className="shrink-0 text-sm text-muted-foreground">Qty {line.quantity}</span>
              </FieldBox>
            </li>
          ))}
      </ul>
    </ModalShell>
  );
}
