import { useState } from "react";
import SupplierName from "@/components/supplier/SupplierName";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Check, CircleAlert, CloudDownload, CloudOff, Pencil, RefreshCw, Undo2, X } from "lucide-react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import DetailGrid from "@/components/record/DetailGrid";
import LinerList from "@/components/record/LinerList";
import SectionHeader from "../ui/SectionHeader";
import StatusBadge from "../StatusBadge";
import {
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_WITHHOLDING_LABELS,
  IPAS_ERROR,
  IPAS_EVENT_LABELS,
  IPAS_HEADER_FIELD,
  IPAS_STATUS_SOURCE,
  IPAS_STATUS_LABELS,
  IPAS_SUPPLIER_ORIGIN_FIELDS,
  IPAS_TICK_SIDE_LABELS,
  IPAS_TYPED_STATUS_LABELS,
  IPAS_LANDED_COST_SPLIT_LABELS,
  IPAS_OVERRIDE,
  IPAS_PRIORITY_LABELS,
  IPAS_PURPOSE_LABELS,
  IPAS_SIGNOFF_ROLE_LABELS,
  IPAS_SOURCE_LABELS,
  IPAS_WARNING,
  ODOO_PO_STATE_LABELS,
  ipasSectionLabel,
} from "../../constants/ipas";
import { changeNoteSummary, formatAmount, ipasErrorMessage } from "../../utils/ipas";
import { ipasService } from "../../services/ipasService";
import { ipasKey } from "./ipasKeys";
import { Input } from "../ui/input";
import { formatDay } from "../../utils/ipasPayments";
import { formatPercent, paymentKindWithPercent } from "../../utils/ipasPaymentPercent";
import { formatDate } from "../../utils/formatDate.js";
import ReadTick from "@/components/record/ReadTick";
import { Link } from "react-router";
import { sorHref } from "@/utils/sorLink";
import IpasFilesList from "./IpasFilesList";
import { PAPER_CHECK_CORRECT_BY_LABELS } from "@/constants/paperCheck";
import { useBare, useEditable } from "@/components/record/sectionChrome";

/** One numbered section of the IPAS, as the sheet draws it. */
export function IpasSection({ title, aside, children }) {
  // In the drawer and in place the row or drawer header already names the section: no card frame, no title.
  const bare = useBare();
  if (bare) {
    return (
      <section>
        {aside && <div className="mb-3 text-xs text-muted-foreground">{aside}</div>}
        {children}
      </section>
    );
  }
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {aside && <div className="text-xs text-muted-foreground">{aside}</div>}
      </header>
      <div className="px-4 py-3">{children}</div>
    </section>
  );
}

/** The mark every value read from Odoo carries (the printed form's "● Odoo"). */
export function OdooMark({ children = "Odoo" }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <span className="size-1.5 rounded-full bg-blue-9" aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * An Odoo value Purchasing may override (Entity, Source Doc., Analytic Dist.):
 * what the IPAS uses, with Odoo's current value beside an override and one
 * action to go back to it. `state` is one of `ipas.overrides`. Returns the
 * detail-grid item.
 */
function overrideItem(state, canChange, onEdit, onReset) {
  return {
    label: state.label,
    value: (
      <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{state.value ?? "—"}</span>
        {state.overridden ? (
          <>
            <StatusBadge theme="amber" label="Overridden" />
            <span className="text-xs font-normal text-muted-foreground">Odoo: {state.odoo ?? "blank"}</span>
          </>
        ) : (
          state.odoo !== null && <OdooMark />
        )}
        {canChange && (
          <span className="inline-flex items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              className="gap-1 text-muted-foreground"
              aria-label={`Override ${state.label}`}
              onClick={() => onEdit(state.field)}
            >
              <Pencil size={12} />
              Override
            </Button>
            {state.overridden && (
              <Button
                variant="ghost"
                size="xs"
                className="gap-1 text-muted-foreground"
                aria-label={`Reset ${state.label} to Odoo`}
                onClick={() => onReset(state.field)}
              >
                <Undo2 size={12} />
                Reset to Odoo
              </Button>
            )}
          </span>
        )}
      </span>
    ),
  };
}

/**
 * A value Purchasing types and Odoo fills only while it is blank (supplier
 * contact, P.I #). `fromOdoo` marks a value that is still Odoo's. Returns the
 * detail-grid item.
 */
function typedItem({ label, value, fromOdoo, canChange, onEdit }) {
  return {
    label,
    value: (
      <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{value ?? "—"}</span>
        {fromOdoo && <OdooMark>Filled from Odoo</OdooMark>}
        {canChange && (
          <Button
            variant="ghost"
            size="xs"
            className="gap-1 text-muted-foreground"
            aria-label={`Edit ${label}`}
            onClick={onEdit}
          >
            <Pencil size={12} />
            Edit
          </Button>
        )}
      </span>
    ),
  };
}

/**
 * Banners for what the stored copy says: a PO cancelled in Odoo (the IPAS stays
 * open), an S-number mismatch, a filed IPAS whose PO has since changed, and an
 * Odoo that didn't answer. None of them changes the IPAS.
 */
export function IpasWarnings({ ipas, refresh, onRetry, retrying = false, canMarkChecked = false }) {
  const banners = [];
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const markChecked = useMutation({
    mutationFn: (references) => ipasService.markSorWarningChecked(ipas.id, references, reason),
    onSuccess: () => {
      setAsking(false);
      setReason("");
      toast.success("S0 warning marked checked.");
      return queryClient.invalidateQueries({ queryKey: ipasKey(ipas.id) });
    },
    onError: (error) => toast.error(ipasErrorMessage(error)),
  });
  // The Odoo-didn't-answer banner can be dismissed; the page keeps the stored copy either way.
  const [refreshDismissed, setRefreshDismissed] = useState(false);

  for (const warning of ipas.warnings ?? []) {
    if (warning.code === IPAS_WARNING.PO_CANCELLED_IN_ODOO) {
      banners.push({
        key: warning.code,
        tone: "red",
        title: "Odoo PO cancelled",
        body: "This IPAS stays open until Purchasing cancels it.",
      });
    } else if (warning.code === IPAS_WARNING.SOR_MISMATCH) {
      banners.push({
        key: warning.code,
        tone: "amber",
        title: "This IPAS names an SOR the Odoo PO doesn't",
        body: `Odoo doesn't name ${warning.onlyInIpas.join(", ")}. Nothing has changed; check the SORs.`,
        extra: canMarkChecked ? (
          asking ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why is this fine?"
                aria-label="Reason the S0 warning is fine"
                maxLength={300}
                // The box keeps its own width, so its buttons sit beside it where there is room.
                containerClassName="w-64 max-w-full"
                className="h-8 bg-card"
              />
              <Button
                size="sm"
                disabled={!reason.trim() || markChecked.isPending}
                onClick={() => markChecked.mutate(warning.onlyInIpas)}
              >
                {markChecked.isPending ? "Saving…" : "Mark checked"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="outline" className="mt-2 bg-card" onClick={() => setAsking(true)}>
              Mark checked
            </Button>
          )
        ) : null,
      });
    } else if (warning.code === IPAS_WARNING.ODOO_CHANGED_SINCE_FILING) {
      banners.push({
        key: warning.code,
        tone: "amber",
        title: "Odoo has changed since filing",
        body: "The filed copy below is unchanged.",
      });
    }
  }

  if (refresh && refresh.ok === false && !refreshDismissed) {
    banners.push({
      key: "refresh",
      // A side note, not a problem: the page works on the stored copy. One quiet line, never a yellow box.
      tone: "quiet",
      onDismiss: () => setRefreshDismissed(true),
      icon: CloudOff,
      title:
        refresh.reason === IPAS_ERROR.PO_NOT_FOUND
          ? "This Odoo PO is no longer in Odoo"
          : refresh.reason === IPAS_ERROR.ODOO_UNAVAILABLE
            ? "Odoo didn't answer"
            : "The Odoo copy couldn't be refreshed",
      body: `Showing the copy from ${refresh.fetchedAt ? formatDate(refresh.fetchedAt) : "the last fetch"}.`,
      retry: true,
    });
  }

  if (banners.length === 0) return null;

  return (
    <div className="space-y-2">
      {banners.map(({ key, tone, alert, onDismiss, icon: Icon = CircleAlert, title, body, retry, extra }) =>
        tone === "quiet" ? (
          <p key={key} role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="ipas-refresh-note">
            <span className="flex min-w-0 flex-1 basis-56 items-start gap-2">
              <Icon size={14} className="mt-px shrink-0" aria-hidden="true" />
              <span className="min-w-0">
                <span className="font-medium text-foreground">{title}.</span> {body}
              </span>
            </span>
            {/* Try again and the hide button stay together, so on a small phone the X does not sit alone on its own line. */}
            <span className="ml-auto flex items-center gap-2">
              {onRetry && (
                <Button
                  variant="link"
                  className="h-auto gap-1 p-0 text-xs font-medium underline underline-offset-4"
                  disabled={retrying}
                  onClick={onRetry}
                >
                  <RefreshCw size={12} aria-hidden="true" className={retrying ? "animate-spin" : undefined} />
                  {retrying ? "Trying again…" : "Try again"}
                </Button>
              )}
              {onDismiss && (
                <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Hide this note" onClick={onDismiss}>
                  <X size={12} aria-hidden="true" />
                </Button>
              )}
            </span>
          </p>
        ) : (
        <div
          key={key}
          role={alert ? "alert" : "status"}
          className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 text-sm ${
            tone === "red" ? "border-red-7 bg-red-3/40 text-red-11" : "border-amber-7 bg-amber-3/40 text-amber-11"
          }`}
        >
          <div className="flex min-w-0 items-start gap-2">
            <Icon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">{title}</p>
              <p className="mt-0.5 text-xs opacity-90">{body}</p>
              {extra}
            </div>
          </div>
          {/* The failed refresh keeps its banner and offers the same refresh again. */}
          {retry && onRetry && (
            <Button size="sm" variant="outline" className="shrink-0 gap-1.5 bg-card" disabled={retrying} onClick={onRetry}>
              <RefreshCw size={14} aria-hidden="true" className={retrying ? "animate-spin" : undefined} />
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          )}
          {onDismiss && (
            <Button size="sm" variant="ghost" className="shrink-0" onClick={onDismiss}>
              Dismiss
            </Button>
          )}
        </div>
        ),
      )}
    </div>
  );
}

/** What changed in the PO since the previous copy: lines added, removed, quantity or price changed. */
export function IpasChangeNote({ note, currency }) {
  if (!note) return null;
  const money = (value) => formatAmount(value, currency);
  return (
    <div role="status" className="mb-3 rounded-lg border border-blue-400 bg-blue-3/40 p-3 text-sm">
      <p className="font-semibold text-blue-11">
        Odoo PO changed{note.at ? ` · ${formatDate(note.at)}` : ""}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">{changeNoteSummary(note)}</p>
      <ul className="mt-2 space-y-1 text-xs text-foreground">
        {note.added.map((line) => (
          <li key={`a-${line.line_id}`}>
            <span className="font-semibold">Added</span> {line.name} · {line.quantity} × {money(line.price_unit)}
          </li>
        ))}
        {note.removed.map((line) => (
          <li key={`r-${line.line_id}`}>
            <span className="font-semibold">Removed</span> {line.name} · {line.quantity} × {money(line.price_unit)}
          </li>
        ))}
        {note.changed.map((line) => (
          <li key={`c-${line.line_id}`}>
            <span className="font-semibold">Changed</span> {line.name}
            {line.quantity_from !== line.quantity_to && (
              <>
                {" "}
                · quantity {line.quantity_from} → {line.quantity_to}
              </>
            )}
            {line.price_unit_from !== line.price_unit_to && (
              <>
                {" "}
                · price {money(line.price_unit_from)} → {money(line.price_unit_to)}
              </>
            )}
          </li>
        ))}
      </ul>
      {note.totalFrom !== note.totalTo && note.totalFrom !== null && (
        <p className="mt-2 text-xs text-muted-foreground">
          Total {money(note.totalFrom)} → {money(note.totalTo)}
        </p>
      )}
    </div>
  );
}

/** Header: Entity, Priority, Source, Purpose, who raised it and when. */
export function IpasHeaderSection({ ipas, canChange: granted = false, onEditOverride, onResetOverride, onEditHeader }) {
  const canChange = useEditable(granted);
  return (
    <IpasSection title="Header">
      <DetailGrid
        items={[
          overrideItem(ipas.overrides[IPAS_OVERRIDE.ENTITY], canChange, onEditOverride, onResetOverride),
          { label: "Priority", value: IPAS_PRIORITY_LABELS[ipas.priority] },
          { label: "Source", value: IPAS_SOURCE_LABELS[ipas.source] },
          { label: "Purpose", value: IPAS_PURPOSE_LABELS[ipas.purpose] },
          { label: "Date created", value: formatDate(ipas.created_at) },
          { label: "Created by", value: ipas.creator?.name },
          typedItem({
            label: "Remarks",
            value: ipas.remarks,
            canChange: canChange && Boolean(onEditHeader),
            onEdit: () => onEditHeader("remarks"),
          }),
        ]}
      />
    </IpasSection>
  );
}

/**
 * Section 1: the PO and its item lines, as Odoo had them when last fetched.
 * Currency, Supplier, item lines and Brand are read-only: a wrong one is fixed
 * on the PO in Odoo. Contact and P.I # are typed and kept.
 */
export function IpasPurchasingSection({ ipas, refreshing = false, canChange: granted = false, onEditHeader, children }) {
  const canChange = useEditable(granted);
  const copy = ipas.odoo_copy ?? {};
  const po = copy.po ?? {};
  const total = ipas.lines.reduce((sum, line) => sum + (Number(line.price_subtotal) || 0), 0);

  return (
    <IpasSection
      title={
        <span className="flex flex-wrap items-center gap-2">
          {ipasSectionLabel("purchasing")}
          <span className="font-mono text-xs font-semibold text-muted-foreground">{ipas.po_number}</span>
        </span>
      }
      aside={
        <span className="inline-flex items-center gap-1.5">
          {refreshing ? <RefreshCw size={12} className="animate-spin" /> : <CloudDownload size={12} />}
          Copy from Odoo, fetched {formatDate(ipas.odoo_fetched_at)}
          {refreshing && " · refreshing"}
        </span>
      }
    >
      <IpasChangeNote note={ipas.changeNote} currency={ipas.currency} />

      <DetailGrid
        items={[
          {
            label: "Purchase Order",
            value: (
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="font-mono">{po.name || ipas.po_number}</span>
                {po.state && (
                  <StatusBadge
                    theme={po.state === "cancel" ? "red" : "blue"}
                    label={ODOO_PO_STATE_LABELS[po.state] || po.state}
                  />
                )}
                <OdooMark />
              </span>
            ),
          },
          {
            label: "Currency",
            value: (
              <span className="inline-flex items-center gap-2">
                <span className="font-mono">{ipas.currency}</span>
                <OdooMark>Odoo · fix on the Odoo PO</OdooMark>
              </span>
            ),
          },
          {
            label: "Supplier",
            value: (
              <span className="inline-flex flex-wrap items-center gap-2">
                <SupplierName supplierId={ipas.odoo_copy?.supplier?.id} name={ipas.supplier} from={ipas.number} />
                <OdooMark />
              </span>
            ),
          },
          typedItem({
            label: "Supplier's name",
            value: ipas.contact,
            fromOdoo: ipas.contactFromOdoo,
            canChange,
            onEdit: () => onEditHeader("supplier_contact"),
          }),
          typedItem({
            label: "P.I #",
            value: ipas.piNumber,
            fromOdoo: ipas.piNumberFromOdoo,
            canChange,
            onEdit: () => onEditHeader("pi_number"),
          }),
        ]}
      />

      <div className="mt-5 space-y-3" data-testid="ipas-lines">
        <SectionHeader title={`Lines · ${ipas.lines.length}`} className="border-b-0 pb-2" />
        <LinerList
          label="Lines"
          empty="The Odoo PO has no item lines."
          total={{ label: "Before tax, as Odoo prices the lines", value: formatAmount(total, ipas.currency) }}
          rows={ipas.lines.map((line) => ({
            key: line.line_id,
            testId: "ipas-line-row",
            main: <span className="whitespace-pre-line">{line.name}</span>,
            sub: [line.brand, line.taxes?.length ? `Taxes: ${line.taxes.join(", ")}` : null].filter(Boolean).join(" · ") || null,
            subWrap: true,
            quantity: `${line.quantity} ${line.unit} × ${formatAmount(line.price_unit, ipas.currency)}`,
            actions: (
              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-foreground">
                {formatAmount(line.price_subtotal, ipas.currency)}
              </span>
            ),
          }))}
        />
      </div>

      {children}
    </IpasSection>
  );
}

/**
 * From an IPAS back to the SOR it serves (#718, story 58): the SOR's PMS tab, where its IPAS are listed, and
 * its S0 Evaluation. Plain link Buttons, like the other record links on this page.
 */
function SorTrailLinks({ sorId }) {
  if (!sorId) return null;
  // Real links (#: z-index): following one leaves the IPAS window, so the SOR never opens underneath it.
  return (
    <span className="ml-2 inline-flex gap-2">
      <Link to={sorHref(sorId, "pms")} className="text-xs font-medium text-foreground underline underline-offset-4">
        PMS tab
      </Link>
      <Link to={`/costing-matrix/${sorId}`} target="_blank" rel="noopener" className="text-xs font-medium text-foreground underline underline-offset-4">
        S0 Evaluation
      </Link>
    </span>
  );
}

/**
 * Section 2: the SORs it serves, the two plain ticks (Googlesheet, Gantt Chart,
 * #241), and Odoo's Source Document and analytic accounts.
 */
export function IpasSalesSection({ ipas, canChange: granted = false, onEditOverride, onResetOverride }) {
  const canChange = useEditable(granted);
  return (
    <IpasSection title={ipasSectionLabel("sales")}>
      <DetailGrid
        items={[
          {
            label: "SORs",
            value:
              ipas.sors.length === 0 ? (
                <span className="font-normal text-muted-foreground">
                  {ipas.isProject ? "No SOR named" : `None; ${IPAS_PURPOSE_LABELS[ipas.purpose]} names no SOR`}
                </span>
              ) : (
                <ul className="space-y-1">
                  {ipas.sors.map((sor) => (
                    <li key={sor.id} className="text-sm">
                      <Link to={sorHref(sor.id)} className="font-mono font-semibold text-foreground underline-offset-4 hover:underline">
                        {sor.salesReference}
                      </Link>
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        · {sor.projectTitle}
                        {sor.stageName ? ` · ${sor.stageName}` : ""}
                      </span>
                      <SorTrailLinks sorId={sor.id} />
                    </li>
                  ))}
                </ul>
              ),
          },
          // The Googlesheet and Gantt Chart ticks are gone from the record (2026-11-06): they only mirrored a spreadsheet.
          overrideItem(ipas.overrides[IPAS_OVERRIDE.SOURCE_DOC], canChange, onEditOverride, onResetOverride),
          overrideItem(ipas.overrides[IPAS_OVERRIDE.ANALYTIC], canChange, onEditOverride, onResetOverride),
        ]}
      />
    </IpasSection>
  );
}

/** One buyer-track row's own mark: where the status came from. */
function SourceNote({ item }) {
  switch (item.source) {
    case IPAS_STATUS_SOURCE.ODOO:
      return <OdooMark>stamped from Odoo</OdooMark>;
    case IPAS_STATUS_SOURCE.DERIVED:
      if (item.via === "transmittals") {
        return (
          <span className="text-xs font-medium text-muted-foreground">
            {item.ticked ? "stamped from TG03 Transmittals" : "from TG03 Transmittals"}
          </span>
        );
      }
      return <span className="text-xs font-medium text-muted-foreground">derived from payments</span>;
    case IPAS_STATUS_SOURCE.TYPED:
      return (
        <span className="text-xs font-medium text-muted-foreground">
          {item.ticked
            ? `typed${item.by?.name ? ` by ${item.by.name}` : ""}${item.at ? ` · ${formatDate(item.at)}` : ""}`
            : "typed by Purchasing"}
        </span>
      );
    case IPAS_STATUS_SOURCE.STAMPED:
      return (
        <span className="text-xs font-medium text-muted-foreground">
          {item.ticked
            ? `stamped${item.by?.name ? ` by ${item.by.name}` : ""}${item.at ? ` · ${formatDate(item.at)}` : ""}`
            : "stamped by Purchasing"}
        </span>
      );
    default:
      return null;
  }
}

function TrackStatus({ item, canChange, onEdit, onStamp, onClearStamp }) {
  const { ticked, partial } = item;
  const detail = item.on ? formatDay(item.on) : item.detail;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm" data-testid={`ipas-track-${item.key}`}>
      <span
        className={`grid size-5 shrink-0 place-items-center rounded-full border ${
          ticked
            ? "border-green-400 bg-green-3/40 text-green-11"
            : partial
              ? "border-amber-400 bg-amber-3/40 text-amber-11"
              : "border-border text-transparent"
        }`}
        aria-hidden="true"
      >
        <Check size={12} strokeWidth={3} />
      </span>
      <span className="font-medium text-foreground">{item.label}</span>
      {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
      <span className="ml-auto inline-flex flex-wrap items-center gap-2">
        {canChange && item.source === IPAS_STATUS_SOURCE.TYPED && (
          <Button variant="ghost" size="xs" className="gap-1 text-muted-foreground" onClick={() => onEdit(item.key)}>
            <Pencil size={12} />
            {ticked ? "Edit date" : "Type date"}
          </Button>
        )}
        {canChange && item.source === IPAS_STATUS_SOURCE.STAMPED && (
          <Button
            variant="ghost"
            size="xs"
            className="gap-1 text-muted-foreground"
            onClick={ticked ? onClearStamp : onStamp}
          >
            {ticked ? <Undo2 size={12} /> : <Check size={12} />}
            {ticked ? "Clear stamp" : "Stamp"}
          </Button>
        )}
        <SourceNote item={item} />
      </span>
    </li>
  );
}

/** What Odoo says beside each Odoo-stamped status. */
function odooDetail(key, statuses) {
  const { receivedInOdoo, createBill } = statuses;
  if (key === "received_in_odoo") {
    const received = receivedInOdoo.ticked
      ? "Received"
      : receivedInOdoo.partial
        ? "Partly received"
        : receivedInOdoo.receiptsTotal > 0
          ? "Not received"
          : null;
    if (!received) return null;
    return receivedInOdoo.receiptsTotal > 0
      ? `${received} · ${receivedInOdoo.receiptsDone} of ${receivedInOdoo.receiptsTotal} receipts done`
      : received;
  }
  if (key === "create_bill") {
    if (!createBill.ticked) return null;
    return createBill.draftsOnly
      ? `${createBill.count} draft ${createBill.count === 1 ? "bill" : "bills"}`
      : `${createBill.count} ${createBill.count === 1 ? "bill" : "bills"}${createBill.drafts ? `, ${createBill.drafts} in draft` : ""}`;
  }
  return null;
}

/**
 * Section 4's buyer facts (With P.O.P, Received in Odoo, Create Bill, Actual Checking with its hand stamp).
 * Each fact says where it came from: Received in Odoo and Create Bill are stamped from Odoo, With P.O.P is
 * derived from the payments, and Actual Checking is stamped by Purchasing. The IPAS Status itself is one
 * dropdown on the record's Status pill (ADR 0054, amended 2026-11-22), not a step list here.
 *
 *   canChange     Purchasing on an open IPAS: stamps Actual Checking
 */
export function IpasStatusSection({ ipas, canChange: granted = false, onStamp, onClearStamp }) {
  const canChange = useEditable(granted);
  const track = ipas.buyerFacts ?? [];

  return (
    <IpasSection title={ipasSectionLabel("status")} aside="The status is picked from the Status at the top. Each change is posted in the Chat.">
      <div className="space-y-4">
        <div>
          <SectionHeader title="Buyer facts" className="border-b-0 pb-2" />
          <ul className="mt-1 divide-y divide-border">
            {track.map((item) => (
              <TrackStatus
                key={item.key}
                item={{
                  ...item,
                  detail:
                    item.source === IPAS_STATUS_SOURCE.ODOO
                      ? (!item.ticked && item.reason) || odooDetail(item.key, ipas.statuses)
                      : item.detail,
                }}
                canChange={canChange}
                onStamp={onStamp}
                onClearStamp={onClearStamp}
              />
            ))}
          </ul>
        </div>
      </div>
    </IpasSection>
  );
}

const OVERRIDE_FIELD_NAMES = {
  entity: "Entity",
  source_doc: "Source Doc.",
  analytic: "Analytic Dist.",
};

const HEADER_FIELD_NAMES = {
  supplier_contact: "Supplier's name",
  pi_number: "P.I #",
  pi_qt_amount: "P.I/QT Amount",
  freight_service_id: "Freight service",
  landed_cost_split: "Landed Cost spread",
  computation_status: "Computation status",
  google_sheet: "Googlesheet",
  gantt_chart: "Gantt Chart",
  remarks: "Remarks",
};

const BANK_FIELD_NAMES = {
  bank_name: "Bank Name",
  account_name: "Account Name",
  account_number: "Account #",
};

const PAYMENT_FIELD_NAMES = {
  kind: "kind",
  paid_on: "date",
  amount: "amount",
  percent_of_order: "% of order",
  php_debited: "pesos taken from the bank",
  charge_fee_php: "charge fee",
  forex_rate: "forex rate",
  doc_stamp_php: "doc stamp",
  misc_fee_php: "misc fee",
  method: "method",
  check_no: "Check No.",
  proof: "proof",
  charged_on: "date",
  amount_php: "amount",
};

/** One header change as words: the value it became. */
function headerChangeText(field, change) {
  const to = change?.to;
  if (typeof to === "boolean") return `${HEADER_FIELD_NAMES[field] ?? field}: ${to ? "ticked" : "not ticked"}`;
  if (to === null || to === undefined || to === "") return `${HEADER_FIELD_NAMES[field] ?? field}: cleared`;
  if (field === "pi_qt_amount") return `${HEADER_FIELD_NAMES[field]}: ${formatAmount(to, null)}`;
  if (field === "landed_cost_split") {
    return `${HEADER_FIELD_NAMES[field]}: ${IPAS_LANDED_COST_SPLIT_LABELS[to] ?? to}`;
  }
  if (field === "withholding") return `Withholding (2307): ${IPAS_WITHHOLDING_LABELS[to] ?? to}`;
  if (field === "computation_status") {
    return `${HEADER_FIELD_NAMES[field]}: ${IPAS_COMPUTATION_STATUS_LABELS[to] ?? to}`;
  }
  return `${HEADER_FIELD_NAMES[field] ?? field}: “${to}”`;
}

const money = (value) => formatAmount(value, null);

/** What a payment or charge event says beside its label, from the snapshot it kept. */
function moneyEventDetail(event) {
  const d = event.detail ?? {};
  const currency = d.currency ? `${d.currency} ` : "";
  switch (event.kind) {
    case "payment_added":
    case "payment_removed": {
      const parts = [paymentKindWithPercent(d.kind, d.percent_of_order), d.amount != null ? `${currency}${money(d.amount)}` : null];
      if (d.php_debited != null) parts.push(`PHP ${money(d.php_debited)} taken from the bank`);
      if (d.method) parts.push(d.method);
      return parts.filter(Boolean).join(" · ");
    }
    case "payment_changed": {
      const changes = d.changes ?? {};
      const changed = Object.keys(changes).map((key) => {
        if (key !== "percent_of_order") return PAYMENT_FIELD_NAMES[key] ?? key;
        const to = changes[key]?.to;
        return to == null ? "% of order cleared" : `% of order to ${formatPercent(to)}%`;
      });
      return [paymentKindWithPercent(d.kind, d.percent_of_order), changed.length ? `changed ${changed.join(", ")}` : null].filter(Boolean).join(" · ");
    }
    case "charge_added":
    case "charge_removed":
      return [d.kind, d.amount_php != null ? `PHP ${money(d.amount_php)}` : null].filter(Boolean).join(" · ");
    case "charge_changed": {
      const changed = Object.keys(d.changes ?? {}).map((key) => PAYMENT_FIELD_NAMES[key] ?? key);
      return [d.kind, changed.length ? `changed ${changed.join(", ")}` : null].filter(Boolean).join(" · ");
    }
    default:
      return null;
  }
}

/** The one line a history row adds beside its label, or null. */
function eventDetail(event) {
  const detail = event.detail ?? {};
  switch (event.kind) {
    case "cancelled":
      return detail.reason ? `“${detail.reason}”` : null;
    case "override_set":
      return `${OVERRIDE_FIELD_NAMES[detail.field] ?? detail.field}: “${detail.to}”${detail.odoo ? ` (Odoo: ${detail.odoo})` : ""}`;
    case "override_reset":
      return `${OVERRIDE_FIELD_NAMES[detail.field] ?? detail.field} back to Odoo${detail.odoo ? `: ${detail.odoo}` : ""}`;
    case "header_changed":
      return Object.entries(detail.fields ?? {})
        .map(([field, change]) => headerChangeText(field, change))
        .join("; ");
    case "filled_from_odoo":
      return (detail.fields ?? []).map((field) => HEADER_FIELD_NAMES[field] ?? field).join(", ");
    case "odoo_copy_changed": {
      const note = detail.note;
      if (!note) {
        return detail.po_state_to ? `Odoo PO is now ${ODOO_PO_STATE_LABELS[detail.po_state_to] ?? detail.po_state_to}` : null;
      }
      const parts = [];
      if (note.added?.length) parts.push(`${note.added.length} added`);
      if (note.removed?.length) parts.push(`${note.removed.length} removed`);
      if (note.changed?.length) parts.push(`${note.changed.length} changed`);
      return parts.join(", ") || null;
    }
    case "approvals_cleared": {
      const sections = (detail.sections ?? []).map((s) => ipasSectionLabel(s)).join(" and ");
      return [detail.reason, sections ? `${sections} back to awaiting approval` : null].filter(Boolean).join(" · ") || null;
    }
    case "signed":
      return [
        `Section ${ipasSectionLabel(detail.section)} ${IPAS_SIGNOFF_ROLE_LABELS[detail.role]?.toLowerCase() ?? detail.role}`,
        detail.signature_declined ? "without a signature" : null,
      ]
        .filter(Boolean)
        .join(" · ");
    case "sent_back":
    case "approval_undone":
      return [
        `Section ${ipasSectionLabel(detail.section)}`,
        detail.reason ? `“${detail.reason}”` : null,
        detail.cleared_section_7?.length > 0
          ? `also cleared ${ipasSectionLabel("filing")}: ${detail.cleared_section_7.map((role) => IPAS_SIGNOFF_ROLE_LABELS[role]?.toLowerCase() ?? role).join(", ")}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ");
    case "filed":
      return `Section ${ipasSectionLabel("filing")} approved · ${IPAS_COMPUTATION_STATUS_LABELS[detail.computation_status] ?? "LC Odoo Done"}`;
    case "reopened": {
      const cleared = (detail.cleared ?? []).map((role) => IPAS_SIGNOFF_ROLE_LABELS[role]?.toLowerCase() ?? role);
      return [
        detail.reason ? `“${detail.reason}”` : null,
        cleared.length ? `cleared section ${ipasSectionLabel("filing")}: ${cleared.join(", ")}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "odoo_changed_since_filing": {
      const note = detail.note;
      if (!note) return null;
      const parts = [];
      if (note.added?.length) parts.push(`${note.added.length} added`);
      if (note.removed?.length) parts.push(`${note.removed.length} removed`);
      if (note.changed?.length) parts.push(`${note.changed.length} changed`);
      return parts.join(", ") || null;
    }
    case "bank_details_set":
    case "bank_details_changed": {
      // Which fields, never the values: the history is wider than bank details.
      const names = (detail.fields ?? []).map((field) => BANK_FIELD_NAMES[field] ?? field);
      const parts = [names.length ? `${event.kind === "bank_details_set" ? "typed" : "changed"} ${names.join(", ")}` : null];
      if (detail.flagged) parts.push("flagged");
      else if (detail.was_flagged) parts.push("flag cleared");
      return parts.filter(Boolean).join(" · ") || null;
    }
    case "account_flagged":
      return "Differs from this supplier's last IPAS";
    case "account_check_called":
      return `Account ending ${detail.last4} · spoke to ${detail.spoke_to} on ${detail.called_on} · number from: ${detail.number_source}`;
    case "account_check_confirmed":
    case "account_check_rejected":
      return `Account ending ${detail.last4}`;
    case "documents_suggested":
      return (detail.labels ?? []).join(", ") || null;
    case "document_added":
      return [detail.label, detail.by_hand ? "added by hand" : null].filter(Boolean).join(" · ");
    case "document_ticked": {
      const side = IPAS_TICK_SIDE_LABELS[detail.side] ?? detail.side;
      return `${detail.label}: ${side} ${detail.value ? "ticked" : "unticked"}`;
    }
    case "document_attachment_set":
    case "document_attachment_removed":
    case "document_removed":
      return detail.label ?? null;
    case "supplier_origin_changed":
      return Object.entries(detail.fields ?? {})
        .map(([column, change]) => {
          const name = IPAS_SUPPLIER_ORIGIN_FIELDS.find((f) => f.column === column)?.label ?? column;
          return change?.to ? `${name}: ${formatDay(change.to)}` : `${name}: cleared`;
        })
        .join("; ");
    case "status_typed":
    case "status_cleared": {
      const name = IPAS_TYPED_STATUS_LABELS[detail.status] ?? detail.status;
      return detail.to ? `${name}: ${formatDay(detail.to)}` : `${name}: cleared`;
    }
    case "status_changed": {
      const from = IPAS_STATUS_LABELS[detail.from] ?? detail.from ?? "none";
      const to = IPAS_STATUS_LABELS[detail.to] ?? detail.to;
      const cleared = (detail.cleared ?? []).map((step) => IPAS_STATUS_LABELS[step] ?? step);
      return [`${from} → ${to}${detail.date ? ` · ${formatDay(detail.date)}` : ""}`, cleared.length ? `cleared ${cleared.join(", ")}` : null]
        .filter(Boolean)
        .join(" · ");
    }
    case "compliance_answered":
      return detail.to ? "Answered Yes" : "Answered No";
    case "compliance_kind_added":
    case "compliance_kind_removed":
      return detail.kind ?? null;
    case "compliance_ticked":
      return [detail.kind, detail.done_on ? formatDay(detail.done_on) : null, detail.note ? `“${detail.note}”` : null].filter(Boolean).join(" · ");
    case "compliance_unticked":
      return detail.kind ?? null;
    case "compliance_file_added":
    case "compliance_file_removed":
      return [detail.kind, detail.file_name].filter(Boolean).join(" · ");
    case "paper_check_sent":
      return `Version ${detail.version}: asks for ${(detail.facts ?? []).join(", ")}`;
    case "paper_check_answered":
      return `Try ${detail.try}: ${detail.different ? `${detail.different} of ${detail.total} different` : "everything matches"}`;
    case "paper_check_cancelled":
      return `Version ${detail.version}${detail.replaced ? ", replaced by a new link" : ""}`;
    case "paper_check_correction_set": {
      const who = (value) => PAPER_CHECK_CORRECT_BY_LABELS[value] ?? "Not decided";
      const change = detail.from === detail.to ? who(detail.to) : `${who(detail.from)} → ${who(detail.to)}`;
      return `${detail.label}: ${change}${detail.note ? `. Note: ${detail.note}` : ""}`;
    }
    case "expected_arrival_set":
      return `${detail.from ? `${formatDay(detail.from)} → ` : ""}${formatDay(detail.to)}${detail.reason ? ` · “${detail.reason}”` : ""}`;
    case "expected_arrival_skipped":
      return detail.date ? `${formatDay(detail.date)} passed; asked again tomorrow` : "No date; asked again tomorrow";
    case "status_remark_changed":
      return detail.to ? `“${detail.to}”` : "cleared";
    case "status_date_changed":
      return `${IPAS_STATUS_LABELS[detail.step] ?? detail.step}: ${detail.from ? `${formatDay(detail.from)} → ` : ""}${formatDay(detail.to)}`;
    case "direct_delivery_changed":
      return detail.to ? "Direct delivery to client: on" : "Direct delivery to client: off";
    case "item_location_changed":
      return detail.to ? `Item Location: ${detail.to}` : "Item Location: cleared";
    case "on_hold_set":
    case "on_hold_changed":
      return detail.note ? `“${detail.note}”` : null;
    case "on_hold_cleared":
      return detail.reason === "filed" ? "Filed" : null;
    case "payment_added":
    case "payment_changed":
    case "payment_removed":
    case "charge_added":
    case "charge_changed":
    case "charge_removed":
      return moneyEventDetail(event);
    default:
      return null;
  }
}

/** Every change to the IPAS, oldest first. Nobody can edit or delete it. */
export function IpasHistorySection({ events, ipas = null }) {
  return (
    <IpasSection title="History" aside="Kept as it happened; nobody can edit it.">
      {ipas && <IpasFilesList ipas={ipas} />}
      {events.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">Nothing recorded yet.</p>
      ) : (
        <ol className="divide-y divide-border">
          {events.map((event) => {
            const detail = eventDetail(event);
            return (
              <li key={event.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                <span className="font-medium text-foreground">{IPAS_EVENT_LABELS[event.kind] || event.kind}</span>
                {detail && <span className="text-muted-foreground">{detail}</span>}
                <span className="ml-auto text-xs text-muted-foreground">
                  {event.kind === "paper_check_answered" ? "The supplier · " : event.actor?.name ? `${event.actor.name} · ` : ""}
                  {formatDate(event.created_at)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </IpasSection>
  );
}
