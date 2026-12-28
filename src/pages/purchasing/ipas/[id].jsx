import RecordNotFound from "@/components/ui/RecordNotFound";
import { isRecordId } from "@/utils/recordLink";
import { useEffect, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import ProtectedRoute from "../../../components/ProtectedRoute";
import { Button } from "../../../components/ui/button";
import ModalShell from "../../../components/ui/ModalShell";
import PageLoading from "../../../components/ui/PageLoading";
import QueryError from "../../../components/ui/QueryError";
import ConfirmDialog from "../../../components/ui/ConfirmDialog";
import { Textarea } from "../../../components/ui/textarea";
import { FieldBox } from "../../../components/ui/FieldBox";
import EditPurposeSorsDialog from "../../../components/ipas/EditPurposeSorsDialog";
import EditValueDialog from "../../../components/ipas/EditValueDialog";
import SendBackDialog from "../../../components/ipas/SendBackDialog";
import ReturnDialog from "../../../components/ipas/ReturnDialog";
import FilingDialog from "../../../components/ipas/FilingDialog";
import { IpasFiledNotice } from "../../../components/ipas/IpasFiling";
import { IpasWarnings } from "../../../components/ipas/IpasSections";
import IpasJourney from "../../../components/ipas/record/IpasJourney";
import IpasChat from "../../../components/ipas/IpasChat";
import { journeyFor } from "../../../components/ipas/record/journey";
import RecordHeader from "../../../components/record/RecordHeader";
import { useIpasAccreditationPill } from "../../../components/ipas/record/useIpasAccreditationPill";
import PropertyPills from "../../../components/record/PropertyPills";
import RecordWithRail from "../../../components/record/RecordWithRail";
import { ipasBadge, ipasLine, ipasPills } from "../../../components/ipas/record/recordFacts";
import InlineError from "../../../components/record/InlineError";
import EditableSections from "../../../components/ipas/record/EditableSections";
import MoneySummary from "../../../components/ipas/record/MoneySummary";
import HeaderActions from "../../../components/ipas/record/HeaderActions";
import { buildBlocks } from "../../../components/ipas/record/blocks";
import { digestIpas, filingSummary } from "../../../components/ipas/record/digest";
import { useEditSection } from "../../../components/ipas/record/useEditSection";
import { loadedVersion, useIpasChanged } from "../../../components/ipas/record/useIpasChanged";
import { useSectionsOpen } from "../../../components/ipas/record/useSectionsOpen";
import {
  ipasKey,
  ipasPendingKey,
  ipasPendingPrefix,
  ipasRefreshKey,
  ipasSignerListsKey,
  markIpasListStale,
  refreshIpasList,
} from "../../../components/ipas/ipasKeys";
import IpasListPage from "./index";
import { refreshApprovalQueue } from "../../../components/approval/afterAnswer";
import { ipasService } from "../../../services/ipasService";
import * as optimistic from "../../../utils/ipasOptimistic";
import { suggestStatus } from "../../../utils/ipasStatusSuggestion";
import { openPrintWindow, printIpas } from "../../../lib/pdf/ipasPrinter";
import { undoableSuccessToast } from "../../../components/ui/CustomToast";
import { useAuth } from "../../../context/AuthContext";
import { getPermissionContext, isViewOnlyIpas } from "../../../utils/permissions";
import { ipasErrorMessage, odooRefreshMoved } from "../../../utils/ipas";
import { askLine, askPurposeLocks, askWhat } from "../../../utils/ipasPaymentAsk";
import { isBlankCharge } from "../../../utils/ipasDocuments";
import { notAskedYet } from "../../../utils/ipasPaymentQueue";
import IpasStatusControl from "../../../components/ipas/IpasStatusControl";
import IpasStatusRemark from "../../../components/ipas/IpasStatusRemark";
import IpasExpectedArrival from "../../../components/ipas/IpasExpectedArrival";
import IpasComplianceLine from "../../../components/ipas/IpasComplianceLine";
import IpasPaymentStatusPill from "../../../components/ipas/IpasPaymentStatusPill";
import AskForPaymentDialog from "../../../components/ipas/AskForPaymentDialog";
import { accountStopped } from "../../../utils/ipasAccountCheck";
import IpasStatusGuideButton from "../../../components/ipas/IpasStatusGuide";
import { parseAmountInput } from "../../../utils/ipasPayments";
import {
  canSendBackSection7,
  canSetComputationStatus,
  isLandedCostFinal,
  section7Rights,
  signoffRights,
} from "../../../utils/ipasSignoffs";
import { formatDate } from "../../../utils/formatDate.js";
import {
  IPAS_COMPUTATION_STATUS,
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_HEADER_FIELD,
  IPAS_OVERRIDE_FIELDS,
  IPAS_SIGNER_LIST,
  IPAS_SIGNOFF_ROLE,
  IPAS_SIGNOFF_ROLE_LABELS,
  IPAS_STATE,
  IPAS_TICK_SIDE,
  IPAS_STATUS_LABELS,
  IPAS_STATUS,
  ipasStatusesFor,
  IPAS_UNDO_APPROVAL_SECTIONS,
  ipasSectionLabel,
  ipasSectionNo,
  ipasSectionWord,
} from "../../../constants/ipas";
import { useRecordClose } from "@/hooks/useRecordTrail";

const LIST_PATH = "/purchasing/ipas";

/** A new charge is saved before its file; when only the file failed, the charge stays and this says so. */
function sayFileNotSaved(charge) {
  if (charge?.fileNotSaved) toast.error("The charge is saved, but its file is not. Attach it in 3 · Costs.", { duration: 8000 });
}

const HEADER_LABELS = {
  [IPAS_HEADER_FIELD.SUPPLIER_CONTACT]: "Supplier's name",
  [IPAS_HEADER_FIELD.PI_NUMBER]: "P.I #",
  [IPAS_HEADER_FIELD.PI_QT_AMOUNT]: "P.I/QT Amount",
  [IPAS_HEADER_FIELD.REMARKS]: "Remarks",
};

/** The fixed currency shown before a typed amount ("PHP", "USD"; pesos when the PO has none). */
function currencyPrefix(currency) {
  return (currency || "PHP").toString().toUpperCase();
}

/** The value a typed header field starts from in its dialog. */
function typingInitialValue(field, ipas) {
  switch (field) {
    case IPAS_HEADER_FIELD.SUPPLIER_CONTACT:
      return ipas.contact ?? "";
    case IPAS_HEADER_FIELD.PI_NUMBER:
      return ipas.piNumber ?? "";
    case IPAS_HEADER_FIELD.REMARKS:
      return ipas.remarks ?? "";
    case IPAS_HEADER_FIELD.PI_QT_AMOUNT:
      return ipas.piQtAmount === null || ipas.piQtAmount === undefined ? "" : String(ipas.piQtAmount);
    default:
      return "";
  }
}

/**
 * One IPAS (issues #242 and #243, spec #241): the header, section 1 with the
 * item lines, section 2, and the Odoo-stamped statuses of section 6.
 *
 * Opening it refreshes the copy from Odoo beside the stored one, which paints
 * at once: a slow or silent Odoo never holds the page, and the last copy shows
 * with its fetch time. Purchasing overrides Entity, Source Doc. and Analytic
 * Dist. (Odoo's value stays beside the override, one action resets it), types
 * the contact and P.I # (Odoo fills them only while blank), changes Purpose and
 * SORs and cancels it, until it is filed. Every value read from Odoo carries
 * the Odoo mark.
 *
 * #244 adds the money: payments in section 1 and charges in section 3
 * (Purchasing or Finance), the typed P.I/QT Amount and the freight service,
 * and, in section 6, the computation status and Landed Cost with its
 * Draft or Final mark.
 *
 * #245 adds bank details to section 3, with the changed-account flag beside the
 * Account #. Purchasing types them; Finance and the section 1 and 3 approvers
 * read them; anyone else the database refuses never sees the block.
 *
 * #246 adds the documents (section 3: two ticks per row, Purchasing's and
 * Finance's own), the typed Item Location (section 5) and, in section 6,
 * Supplier Origin (Import only) and the buyer track with the source of each
 * status.
 *
 * #247 adds the sign-offs of sections 1 and 3 at the foot of each: Submitted
 * (Purchasing access), Approved (the section's list, never the submitter) and
 * Return with a reason (the section's list). Each person is offered only
 * what the database will let them do; it refuses the rest.
 *
 * #248 adds section 7 (Received, Noted and Checked, then Approved, which files
 * the IPAS after a confirmation that lists the required documents nobody has
 * ticked) and the filed state: a banner, every edit control gone, and a Super
 * Admin's Reopen with a reason.
 */
function IpasPage({ onClose }) {
  const { id } = useParams();
  // A chat notification opens `?view=chat`: the page jumps to the chat.
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const chatFocus = searchParams.get("view") === "chat";
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const permissions = getPermissionContext(user);
  const { hasPurchasingFlow, hasFinanceFlow, hasLogisticsFlow, isSuperAdmin } = permissions;
  // View only reads the stored copy: refreshing it writes, and the database refuses them (#1849).
  const viewOnly = isViewOnlyIpas(permissions);
  const by = user ? { id: user.id, name: user.name, avatarPath: user.avatarPath ?? user.avatar_path ?? null } : null;

  // UI first: apply `edit` to the cached IPAS at once and return what undoes it. The
  // server catches up behind (each mutation refetches when it settles); a failure
  // puts the page back and says why, with Retry.
  const patchCache = (edit) => {
    const key = ipasKey(id);
    queryClient.cancelQueries({ queryKey: key });
    const previous = queryClient.getQueryData(key);
    if (previous?.raw) queryClient.setQueryData(key, optimistic.reshapeIpas(previous, edit));
    return () => {
      if (previous) queryClient.setQueryData(key, previous);
      queryClient.invalidateQueries({ queryKey: key });
    };
  };
  // The Return dialog: { section | null, from } while open. `section` null lists every section the viewer may return.
  const [returning, setReturning] = useState(null);
  // The Approve and file dialog, and where it was started ({ from }), or null when shut.
  const [filing, setFiling] = useState(null);
  const [reopening, setReopening] = useState(false);
  const [holding, setHolding] = useState(false);
  const [editingAsk, setEditingAsk] = useState(null); // the open ask being changed from its grey row (#1225)
  const [askingPayment, setAskingPayment] = useState(false); // opened by picking For Payment (2026-11-27)
  // What the edit form starts on when a button of the read view opened it: { add: "payments" | "charges" } for a new
  // row in 2 · Payments, { show: <row id> } for a paid row's pencil in 3 · Costs.
  const [editRequest, setEditRequest] = useState(null);
  // Marking Landed Cost final while some usual charges were never asked for: { status, from } while it asks (ADR 0063).
  const [finalizing, setFinalizing] = useState(null);
  // A failed move, shown at the place it was started (card or drawer footer), with Retry.
  const [failure, setFailure] = useState(null);
  // The IPAS this viewer just signed, so the card can point at the next one waiting for them.
  const [signedId, setSignedId] = useState(null);
  // A failed change (see failChange), kept with Retry where it was made: `key` is the
  // edit view's section, or null on the overview (a Logistics pick, the status stamp, Mark costs undo).
  const [changeFailure, setChangeFailure] = useState(null);

  const [editing, setEditing] = useState(false);
  // Counts the long form's successful saves, so it can clear what it holds when a Retry finishes the job.
  const [savedCount, setSavedCount] = useState(0);
  const [removing, setRemoving] = useState(null); // { type: "payment" | "charge", row }
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [overriding, setOverriding] = useState(null);
  const [typing, setTyping] = useState(null);
  const [removingDocument, setRemovingDocument] = useState(null);
  // The IPAS Status guide ("?" beside the Status pill, or the dropdown's last row).
  const [statusGuide, setStatusGuide] = useState(false);
  // Which section blocks are open (several can be; ?open= names one on arrival), and each block's
  // header, so focus can go back to it.
  const sections = useSectionsOpen();
  // The section in the edit view (?edit=), and the section last left, to focus its block on the way back.
  const { key: editKey, edit: openEdit, leave: leaveEdit } = useEditSection();
  // A request the form never took up (the edit view closed first) must not fill a row the next time it opens.
  const sawEditKey = useRef(false);
  useEffect(() => {
    if (editKey) sawEditKey.current = true;
    else if (sawEditKey.current) {
      sawEditKey.current = false;
      setEditRequest(null);
    }
  }, [editKey]);
  const editedKey = useRef(null);
  const rowEls = useRef({});
  // Back from the edit view lands on that section, open, where it was edited from.
  const backToPreview = () => leaveEdit(editKey);

  // The stored copy, at once. The refresh below catches it up.
  const { data: ipas, isLoading, isError, refetch } = useQuery({
    queryKey: ipasKey(id),
    queryFn: () => ipasService.get(id, { refresh: false }),
    enabled: isRecordId(id),
  });
  const accreditationPill = useIpasAccreditationPill(ipas);

  // Edit-form guard (#581): the newest event the form loaded, checked on Save all; and the
  // notice when somebody else changes this IPAS while the form is open.
  const versionRef = useRef(null);
  versionRef.current = loadedVersion(ipas);
  const { by: changedBy, dismiss: dismissChanged } = useIpasChanged({ id, userId: user?.id, active: Boolean(editKey && ipas) });
  const reloadChanged = async () => {
    await refetch();
    dismissChanged();
  };

  // Opening an IPAS refreshes it from Odoo. It never fails the page: when Odoo
  // doesn't answer, the outcome says so and the last copy stays.
  const refresh = useQuery({
    queryKey: ipasRefreshKey(id),
    queryFn: () => ipasService.refresh(id),
    enabled: isRecordId(id) && !viewOnly,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  // Who is on each sign-off list, so the page offers Approve and Return only
  // to people on one. It never fails the page: no lists reads as nobody.
  const { data: signerLists } = useQuery({
    queryKey: ipasSignerListsKey,
    queryFn: () => ipasService.getSignerLists(),
    enabled: isRecordId(id),
  });

  // Leaving the edit view (its link, or Back) returns to the overview with that section's header focused.
  useEffect(() => {
    if (editKey) {
      editedKey.current = editKey;
      return;
    }
    const from = editedKey.current;
    if (!from) return;
    editedKey.current = null;
    rowEls.current[from]?.focus();
  }, [editKey]);

  // The refresh reads the IPAS again only when it moved something the record shows; the
  // list behind the window is marked out of date, not read again (#928). When nothing
  // moved, only the fetch time is new.
  useEffect(() => {
    const outcome = refresh.data;
    if (!refresh.dataUpdatedAt || !outcome) return;
    if (odooRefreshMoved(queryClient.getQueryData(ipasKey(id)), outcome)) {
      queryClient.invalidateQueries({ queryKey: ipasKey(id) });
      markIpasListStale(queryClient);
    } else if (outcome.ok && !outcome.skipped && outcome.fetchedAt) {
      queryClient.setQueryData(ipasKey(id), (old) => (old ? { ...old, odoo_fetched_at: outcome.fetchedAt } : old));
    }
  }, [refresh.dataUpdatedAt, refresh.data, id, queryClient]);

  const changed = () => {
    setChangeFailure(null);
    queryClient.invalidateQueries({ queryKey: ipasKey(id) });
    markIpasListStale(queryClient);
  };

  // A failed change: the toast as ever, and the message kept with Retry, which runs
  // the same change again. In the edit view it sits in that view's header, tagged
  // with its section; on the overview it sits at the top of the page.
  const failChange = (error, retry) => {
    const message = ipasErrorMessage(error);
    toast.error(message);
    setChangeFailure({ key: editKey ?? null, message, retry });
  };
  // Only the failure made in the view now showing.
  const shownFailure = changeFailure?.key === (editKey ?? null) ? changeFailure : null;

  // A sign-off moves the Approval Center queue and its badge too.
  const signoffChanged = () => {
    changed();
    queryClient.invalidateQueries({ queryKey: ipasPendingPrefix });
    refreshApprovalQueue(queryClient);
  };

  // A failed move: the toast as ever, and the message kept at the move's origin
  // (`from`: the key and where it was started) with Retry, which runs `retry` again.
  const failMove = (error, from, retry) => {
    const message = ipasErrorMessage(error);
    toast.error(message);
    if (from) setFailure({ key: from.key, origin: from.origin, message, retry });
  };
  const markSigned = () => setSignedId(id);

  const signoff = useMutation({
    mutationFn: ({ section, role }) => ipasService.sign(id, section, role),
    onMutate: ({ section, role }) => ({
      rollback: patchCache(optimistic.giveSignoff({ section, role, by, ipasId: id })),
    }),
    onSuccess: ({ notified }, { section, role }) => {
      if (role === IPAS_SIGNOFF_ROLE.PREPARED) {
        toast.success(
          notified > 0
            ? `Section ${ipasSectionLabel(section)} submitted. The approvers were told.`
            : `Section ${ipasSectionLabel(section)} submitted. Nobody is on its approval list yet.`,
        );
      } else if (section === 8) {
        toast.success("Logistics signed.");
      } else {
        toast.success(`Section ${ipasSectionLabel(section)} approved.`);
      }
      setFailure(null);
      markSigned();
      signoffChanged();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failMove(error, vars.from, () => signoff.mutate(vars));
    },
  });

  // The rail's sign-offs, each given after reading the final IPAS form: "Send for
  // signing" and "Approve" (several sections at once), and the one "Check".
  const signMany = useMutation({
    mutationFn: ({ steps }) => ipasService.signMany(id, steps),
    onSuccess: ({ notified }, { steps }) => {
      const sending = steps.every((step) => step.role === IPAS_SIGNOFF_ROLE.PREPARED);
      toast.success(
        sending
          ? notified > 0
            ? "Sent for signing. The approvers were told."
            : "Sent for signing. Nobody is on the approver lists yet."
          : "Approved.",
      );
      setFailure(null);
      markSigned();
      signoffChanged();
    },
    onError: (error) => {
      toast.error(ipasErrorMessage(error));
      signoffChanged();
    },
  });
  const signCheck = useMutation({
    mutationFn: () => ipasService.signCheck(id),
    onSuccess: () => {
      toast.success("Checked. The filing approver was told.");
      markSigned();
      signoffChanged();
    },
    onError: (error) => toast.error(ipasErrorMessage(error)),
  });

  // Section 7's steps. Approved files the IPAS and goes through the dialog that
  // lists the required documents nobody has ticked; `confirm` is the user's yes.
  const give = useMutation({
    mutationFn: ({ role, confirm }) => ipasService.sign(id, 7, role, { confirm }),
    // Filing (Approved) waits for the server: it freezes the IPAS.
    onMutate: ({ role }) =>
      role === IPAS_SIGNOFF_ROLE.APPROVED
        ? {}
        : { rollback: patchCache(optimistic.giveSignoff({ section: 7, role, by, ipasId: id })) },
    onSuccess: (result, { role }) => {
      if (result.filed) toast.success(`${ipas.number} is filed.`);
      else toast.success(`Section ${ipasSectionLabel(7)} ${IPAS_SIGNOFF_ROLE_LABELS[role].toLowerCase()}.`);
      setFailure(null);
      markSigned();
      signoffChanged();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failMove(error, vars.from, () => give.mutate(vars));
    },
  });

  // The card's next computation status, or any step the body's control picks.
  // The card's step is undoable: its toast restores the status it came from,
  // through this same mutation.
  // #710: only the Markup list sets the retail multiplier and the wholesale discount.
  const { data: canSetMarkup = false } = useQuery({
    queryKey: ["ipas-can-set-markup"],
    queryFn: () => ipasService.canSetMarkup(),
    staleTime: 5 * 60 * 1000,
  });
  const setMarkup = useMutation({
    mutationFn: (values) => ipasService.setMarkup(id, values),
    onSuccess: () => changed(),
    onError: (error, vars) => failChange(error, () => setMarkup.mutate(vars)),
  });

  const setStatus = useMutation({
    mutationFn: ({ computationStatus }) => ipasService.setHeader(id, { computationStatus }),
    onMutate: ({ computationStatus }) => ({
      rollback: patchCache(optimistic.setRow({ computation_status: computationStatus })),
    }),
    onSuccess: (_, { computationStatus, undoTo, undo, from }) => {
      setFailure(null);
      changed();
      if (undo) {
        toast.success(`Computation status is back to ${IPAS_COMPUTATION_STATUS_LABELS[computationStatus]}.`);
      } else if (undoTo !== undefined && from && computationStatus === IPAS_COMPUTATION_STATUS.LC_ODOO_DONE) {
        undoableSuccessToast("Landed Cost is final.", "Undo", () =>
          setStatus.mutate({ computationStatus: undoTo, undo: true }),
        );
      } else if (undoTo !== undefined && from) {
        undoableSuccessToast(`${IPAS_COMPUTATION_STATUS_LABELS[computationStatus]} marked.`, "Undo", () =>
          setStatus.mutate({ computationStatus: undoTo, undo: true }),
        );
      }
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      const retry = () => setStatus.mutate(vars);
      // From the card (the next LC step) the failure shows there; from the edit view, in its header.
      if (vars.from) failMove(error, vars.from, retry);
      else failChange(error, retry);
    },
  });

  // The next IPAS waiting for this viewer, after one of their sign-offs here.
  const pending = useQuery({
    queryKey: ipasPendingKey(user?.id),
    queryFn: () => ipasService.pendingSignoffsFor(user.id),
    enabled: Boolean(user?.id) && signedId === id,
  });
  const nextIpas = signedId === id ? (pending.data ?? []).find((item) => item.ipasId !== id) ?? null : null;

  const reopen = useMutation({
    mutationFn: (reason) => ipasService.reopen(id, reason),
    onSuccess: () => {
      toast.success(`${ipas.number} is open again. The sign-offs of section ${ipasSectionLabel(7)} were cleared.`);
      signoffChanged();
    },
    onError: (error) => toast.error(ipasErrorMessage(error)),
  });

  // A Return, or an Undo approval: both leave the card at once and the server follows.
  const returnSection = useMutation({
    mutationFn: ({ section, mode, reason }) =>
      mode === "undo" ? ipasService.undoApproval(id, section, reason) : ipasService.sendBack(id, section, reason),
    onMutate: ({ section, mode, reason }) => ({
      rollback: patchCache(optimistic.returnSection({ section, undo: mode === "undo", by, reason })),
    }),
    onSuccess: (_, { section, mode }) => {
      setChangeFailure(null);
      if (mode === "undo") {
        toast.success(`Approval of section ${ipasSectionLabel(section)} undone. It waits for an approver again.`);
      } else if (section === 7) {
        toast.success(
          `Section ${ipasSectionLabel(7)} returned. Received, Noted and Checked were cleared and the people who gave them were told.`,
        );
      } else {
        toast.success(`Section ${ipasSectionLabel(section)} returned to its submitter.`);
      }
      signoffChanged();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => returnSection.mutate(vars));
    },
  });

  const override = useMutation({
    mutationFn: ({ field, value }) => ipasService.overrideField(id, field, value),
    onMutate: ({ field, value }) => ({
      rollback: patchCache(optimistic.setRow({ [IPAS_OVERRIDE_FIELDS[field].column]: (value ?? "").trim() || null })),
    }),
    onSuccess: (_, { field }) => {
      toast.success(`${IPAS_OVERRIDE_FIELDS[field].label} overridden. Odoo's value stays beside it.`);
      changed();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => override.mutate(vars));
    },
  });

  const reset = useMutation({
    mutationFn: (field) => ipasService.resetOverride(id, field),
    onMutate: (field) => ({ rollback: patchCache(optimistic.setRow({ [IPAS_OVERRIDE_FIELDS[field].column]: null })) }),
    onSuccess: (_, field) => {
      toast.success(`${IPAS_OVERRIDE_FIELDS[field].label} is back to Odoo's value.`);
      changed();
    },
    onError: (error, field, context) => {
      context?.rollback?.();
      failChange(error, () => reset.mutate(field));
    },
  });

  const typeHeader = useMutation({
    mutationFn: ({ field, value }) =>
      ipasService.setHeader(id, {
        supplierContact: field === IPAS_HEADER_FIELD.SUPPLIER_CONTACT ? value : undefined,
        piNumber: field === IPAS_HEADER_FIELD.PI_NUMBER ? value : undefined,
        piQtAmount: field === IPAS_HEADER_FIELD.PI_QT_AMOUNT ? value : undefined,
        remarks: field === IPAS_HEADER_FIELD.REMARKS ? value : undefined,
      }),
    onMutate: ({ field, value }) => ({
      rollback: patchCache(
        optimistic.setRow(
          optimistic.headerColumns({
            supplierContact: field === IPAS_HEADER_FIELD.SUPPLIER_CONTACT ? value : undefined,
            piNumber: field === IPAS_HEADER_FIELD.PI_NUMBER ? value : undefined,
            piQtAmount: field === IPAS_HEADER_FIELD.PI_QT_AMOUNT ? value : undefined,
            remarks: field === IPAS_HEADER_FIELD.REMARKS ? value : undefined,
          }),
        ),
      ),
    }),
    onSuccess: (_, { field }) => {
      toast.success(`${HEADER_LABELS[field]} saved.`);
      changed();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => typeHeader.mutate(vars));
    },
  });

  // Freight service, the computation status and how charges are spread: one
  // picked value each, kept in history with what it was.
  const pick = useMutation({
    mutationFn: (values) => ipasService.setHeader(id, values),
    onMutate: (values) => ({ rollback: patchCache(optimistic.setRow(optimistic.headerColumns(values))) }),
    onSuccess: () => changed(),
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => pick.mutate(vars));
    },
  });

  // Section 2's two ticks (#241): plain, not sign-off gated.
  const tickSheet = useMutation({
    mutationFn: ({ field, value }) =>
      ipasService.setHeader(id, {
        googleSheet: field === IPAS_HEADER_FIELD.GOOGLE_SHEET ? value : undefined,
        ganttChart: field === IPAS_HEADER_FIELD.GANTT_CHART ? value : undefined,
      }),
    onMutate: ({ field, value }) => ({
      rollback: patchCache(
        optimistic.setRow(
          optimistic.headerColumns({
            googleSheet: field === IPAS_HEADER_FIELD.GOOGLE_SHEET ? value : undefined,
            ganttChart: field === IPAS_HEADER_FIELD.GANTT_CHART ? value : undefined,
          }),
        ),
      ),
    }),
    onSuccess: () => changed(),
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => tickSheet.mutate(vars));
    },
  });

  const remove = useMutation({
    // "reminder" is a charge not asked yet that is not needed: the same removal, said in its own words.
    mutationFn: ({ type, row }) => (type === "payment" ? ipasService.removePayment(row.id) : ipasService.removeCharge(row.id)),
    onMutate: ({ type, row }) => {
      setRemoving(null);
      return { rollback: patchCache(type === "payment" ? optimistic.removePayment(row.id) : optimistic.removeCharge(row.id)) };
    },
    onSuccess: (_, { type, row }) => {
      toast.success(type === "payment" ? "Payment removed." : type === "reminder" ? `${row.kindLabel ?? "The charge"} is off the list.` : "Charge removed.");
      changed();
      if (type === "payment") refreshIpasList(queryClient);
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => remove.mutate(vars));
    },
  });

  // Documents (#246). Each tick is its own department's: the database refuses
  // the other's, and the page only offers each person their own box.
  const tick = useMutation({
    mutationFn: ({ document, side, value }) => ipasService.tickDocument(document.id, side, value),
    onMutate: ({ document, side, value }) => ({ rollback: patchCache(optimistic.tickDocument(document.id, side, value)) }),
    onSuccess: changed,
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => tick.mutate(vars));
    },
  });

  // One file at a time, so each shows at once and a failure leaves the others in place (#1153).
  const attach = useMutation({
    mutationFn: ({ document, file }) => ipasService.addDocumentFile(document.id, { url: file.url, fileName: file.fileName }),
    onMutate: ({ document, file }) => ({ rollback: patchCache(optimistic.addDocumentFile(document.id, file)) }),
    onSuccess: () => {
      toast.success("File attached.");
      changed();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => attach.mutate(vars));
    },
  });

  const detach = useMutation({
    mutationFn: ({ file }) => ipasService.removeDocumentFile(file.id),
    onMutate: ({ document, file }) => ({ rollback: patchCache(optimistic.removeDocumentFile(document.id, file.id)) }),
    onSuccess: () => {
      toast.success("File removed.");
      changed();
    },
    onError: (error, vars, context) => {
      context?.rollback?.();
      failChange(error, () => detach.mutate(vars));
    },
  });

  const suggest = useMutation({
    mutationFn: () => ipasService.suggestDocuments(id),
    onSuccess: (added) => {
      toast.success(added.length === 1 ? `${added[0]} added.` : `${added.length} documents added.`);
      changed();
    },
    onError: (error) => failChange(error, () => suggest.mutate()),
  });

  const removeDocument = useMutation({
    mutationFn: (document) => ipasService.removeDocument(document.id),
    onMutate: (document) => {
      setRemovingDocument(null);
      return { rollback: patchCache(optimistic.removeDocument(document.id)) };
    },
    onSuccess: () => {
      toast.success("Document removed.");
      changed();
    },
    onError: (error, document, context) => {
      context?.rollback?.();
      failChange(error, () => removeDocument.mutate(document));
    },
  });

  // The IPAS Status (#1154): a step picked with its day, or the day of a step already reached.
  // The Status dropdown's pick (and the suggestion's one click): saves at once, no day asked. The
  // database dates it (today, or the day a step already had when going back) and posts the change in
  // the IPAS's Chat. It refuses Done and a Local IPAS's Import steps; the page re-reads on success.
  const saveStatus = useMutation({
    mutationFn: ({ step }) => ipasService.setStatus(id, step, null),
    onSuccess: (_, { step }) => {
      toast.success(`Status set to ${IPAS_STATUS_LABELS[step]}.`);
      changed();
      // Picking For Payment opens the request form when nothing is asked yet, so the Payment column is never blank
      // while the Status says For Payment. Closing the form keeps the step.
      const askOpen = (ipas?.payment_asks ?? []).some((ask) => ask && !ask.closed_at);
      if (step === IPAS_STATUS.FOR_PAYMENT && canRecord && !askOpen) setAskingPayment(true);
    },
    onError: (error, vars) => {
      failChange(error, () => saveStatus.mutate(vars));
    },
  });

  // Ask for payment and withdraw it (ADR 0055): the dialog shows a failure itself, so these only rethrow.
  const editAsk = useMutation({
    mutationFn: ({ askId, ...values }) => ipasService.editPaymentAsk(askId, values),
    onSuccess: () => {
      toast.success("Ask changed.");
      changed();
      refreshIpasList(queryClient);
    },
  });
  const askPayment = useMutation({
    mutationFn: (values) => ipasService.askForPayment(id, values),
    onSuccess: () => {
      toast.success("Payment asked.");
      changed();
      refreshIpasList(queryClient);
    },
  });

  const withdrawAsk = useMutation({
    mutationFn: (askId) => ipasService.withdrawPaymentAsk(askId),
    onSuccess: () => {
      toast.success("Ask withdrawn.");
      changed();
      refreshIpasList(queryClient);
    },
  });

  // The long edit form's one Save (#581): every typed change goes in together, in order (the
  // header and statuses, then payments, charges, documents, bank details and, last, the
  // computation status), and the page re-reads once at the end. The first failure stops the
  // rest and is kept with Retry; what was typed stays in the form. Rows already stored are
  // remembered on the plan (`plan.done`), so a Retry never adds a payment twice.
  const saveAll = useMutation({
    mutationFn: async (plan) => {
      const once = async (key, run) => {
        if (plan.done.has(key)) return;
        await run();
        plan.done.add(key);
      };
      try {
        // Before the first write only: later steps would trip over this save's own events.
        if (!plan.checked) {
          await ipasService.assertUnchanged(id, versionRef.current);
          plan.checked = true;
        }
        for (const item of plan.overrides) {
          if (item.reset) await ipasService.resetOverride(id, item.field);
          else await ipasService.overrideField(id, item.field, item.value);
        }
        if (Object.keys(plan.header).length > 0) await ipasService.setHeader(id, plan.header);
        if (plan.freight !== undefined) await once("freight", () => ipasService.setFreight(id, plan.freight));
        if (plan.withholding !== undefined) await once("withholding", () => ipasService.setWithholding(id, plan.withholding));
        if (plan.directDelivery !== undefined) await ipasService.setDirectDelivery(id, plan.directDelivery);
        if (plan.location !== undefined) await ipasService.setItemLocation(id, plan.location);
        if (plan.stamp !== undefined) await ipasService.stampActualChecking(id, { stamped: plan.stamp });
        // Rows picked as For payment (#1225) are asks, not payments: nothing counts as paid.
        for (const item of plan.asks?.add ?? []) await once(item.key, () => ipasService.askForPayment(id, item.values));
        const { isPhpPo } = plan.payments;
        for (const item of plan.payments.add) await once(item.key, () => ipasService.addPayment(id, item.values, { isPhpPo }));
        for (const item of plan.payments.update) await once(item.key, () => ipasService.updatePayment(item.id, item.values, { isPhpPo }));
        for (const item of plan.charges.add) await once(item.key, async () => sayFileNotSaved(await ipasService.addCharge(id, item.values)));
        for (const item of plan.charges.update) await once(item.key, () => ipasService.fillCharge(item.id, item.values));
        for (const item of plan.documents.add) await once(item.key, () => ipasService.addDocument(id, item.choice));
        for (const item of plan.documents.update) {
          if (plan.done.has(item.key)) continue;
          for (const fileId of item.removeFileIds ?? [])
            await once(`${item.key}:remove:${fileId}`, () => ipasService.removeDocumentFile(fileId));
          for (const [index, file] of (item.addFiles ?? []).entries())
            await once(`${item.key}:add:${index}`, () => ipasService.addDocumentFile(item.id, file));
          if (item.purchasing !== undefined)
            await once(`${item.key}:tick:purchasing`, () => ipasService.tickDocument(item.id, IPAS_TICK_SIDE.PURCHASING, item.purchasing));
          if (item.finance !== undefined)
            await once(`${item.key}:tick:finance`, () => ipasService.tickDocument(item.id, IPAS_TICK_SIDE.FINANCE, item.finance));
          plan.done.add(item.key);
        }
        if (plan.bank) {
          await once("bank", async () => {
            const result = await ipasService.setBankDetails(id, plan.bank);
            if (result.flagged && result.accountChanged) {
              toast.error(`Account # differs from this supplier's last IPAS. It is flagged and its ${ipasSectionWord(3)} approval was cleared.`, {
                duration: 8000,
              });
            }
          });
        }
        if (plan.status !== undefined) await ipasService.setHeader(id, { computationStatus: plan.status });
      } catch (error) {
        // Tells the form which rows are stored already, so they leave it.
        if (error && typeof error === "object") error.doneKeys = [...plan.done];
        throw error;
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ipasKey(id) }),
          plan.payments ? refreshIpasList(queryClient) : markIpasListStale(queryClient),
          plan.done.has("bank") ? queryClient.invalidateQueries({ queryKey: ipasPendingPrefix }) : null,
        ]);
      }
    },
    onSuccess: () => {
      setChangeFailure(null);
      setSavedCount((count) => count + 1);
      toast.success("Saved.");
    },
    onError: (error, plan) => failChange(error, () => saveAll.mutate(plan)),
  });

  const stamp = useMutation({
    mutationFn: (stamped) => ipasService.stampActualChecking(id, { stamped }),
    onMutate: (stamped) => ({ rollback: patchCache(optimistic.stampActualChecking({ stamped, by })) }),
    onSuccess: (_, stamped) => {
      toast.success(stamped ? "Actual Checking stamped." : "Actual Checking stamp cleared.");
      changed();
    },
    onError: (error, stamped, context) => {
      context?.rollback?.();
      failChange(error, () => stamp.mutate(stamped));
    },
  });

  const locate = useMutation({
    mutationFn: (optionId) => ipasService.setItemLocation(id, optionId),
    onMutate: (optionId) => ({ rollback: patchCache(optimistic.setItemLocation(optionId)) }),
    onSuccess: changed,
    onError: (error, optionId, context) => {
      context?.rollback?.();
      failChange(error, () => locate.mutate(optionId));
    },
  });

  // A payment, a charge or an ask was saved from the queue: resolves once the IPAS is read again, so its row is gone.
  const moneyChanged = () => {
    setChangeFailure(null);
    markIpasListStale(queryClient);
    refreshIpasList(queryClient);
    return queryClient.invalidateQueries({ queryKey: ipasKey(id) });
  };

  // The database marks Landed Cost final only when no charge is blank. Whatever reminder is left (the ones the person
  // just said are not needed, and those hidden behind an ask or a paid charge of their kind) goes first.
  const markComputationStatus = async (computationStatus, from) => {
    if (isLandedCostFinal(computationStatus)) {
      const blanks = (queryClient.getQueryData(ipasKey(id))?.charges ?? []).filter(isBlankCharge);
      try {
        for (const charge of blanks) await ipasService.removeCharge(charge.id);
      } catch (error) {
        changed();
        failMove(error, from, () => markComputationStatus(computationStatus, from));
        return;
      }
    }
    setStatus.mutate({ computationStatus, from, undoTo: ipas.computationStatus });
  };

  const cancel = useMutation({
    mutationFn: () => ipasService.cancel(id, reason),
    onSuccess: () => {
      toast.success(`${ipas.number} cancelled. The number is kept.`);
      setCancelling(false);
      setReason("");
      queryClient.invalidateQueries({ queryKey: ipasKey(id) });
      markIpasListStale(queryClient);
    },
    onError: (error) => toast.error(ipasErrorMessage(error)),
  });

  // Printing (#250): two A4 pages through the browser's print dialog. The window
  // opens in the click (a popup blocker allows it there); the refresh from Odoo,
  // unless filed, and the signatures are fetched while it says "Preparing".
  const print = useMutation({
    mutationFn: ({ filingCopy, printWindow }) =>
      printIpas(id, { printWindow, filingCopy, printedBy: user?.name ?? null }),
    onError: (error) => toast.error(error?.message || "The IPAS couldn't be printed."),
    // Printing refreshes from Odoo and may write events; reload so the form's version is current (#585).
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ipasKey(id) });
      markIpasListStale(queryClient);
    },
  });
  const startPrint = (filingCopy) => {
    const printWindow = openPrintWindow();
    if (!printWindow) {
      toast.error("Popup blocked. Allow popups for this site to print.");
      return;
    }
    print.mutate({ filingCopy, printWindow });
  };

  if (isLoading || isError || !ipas) {
    return (
      <ModalShell open exitFirst onOpenChange={(next) => !next && onClose()} size="record" crumbs={["IPAS"]}>
        {isLoading ? (
          <PageLoading label="IPAS" />
        ) : isError ? (
          <QueryError title="This IPAS could not be loaded." onRetry={refetch} />
        ) : (
          <RecordNotFound recordType="IPAS" onBack={onClose} backLabel="Back to IPAS" />
        )}
      </ModalShell>
    );
  }

  const open = ipas.state === IPAS_STATE.OPEN;
  const cancelled = ipas.state === IPAS_STATE.CANCELLED;
  const filed = ipas.state === IPAS_STATE.FILED;
  const canChange = hasPurchasingFlow && open;
  // #789: the Logistics signers (the Warehouse) pick the Item Location too, as the run sheet has them do.
  const onLogisticsList = (signerLists?.[IPAS_SIGNER_LIST.LOGISTICS_SIGNED] ?? []).some((member) => member.employeeId === user?.id);
  const canPickLocation = (hasPurchasingFlow || onLogisticsList) && open;
  // Payments and charges: Purchasing, Finance or a Super Admin (#1222), until Filing.
  const canRecord = (hasPurchasingFlow || hasFinanceFlow || isSuperAdmin) && open;
  const canHold = (hasPurchasingFlow || hasFinanceFlow) && open;
  // The ask for payment (ADR 0055): Purchasing, Finance or a Super Admin (#1222), on an open IPAS. The database decides in the end.
  // The IPAS Status (#1154): Purchasing access, Logistics access or a Super Admin, until Filing.
  const canSetStatusStep = (hasPurchasingFlow || hasLogisticsFlow || isSuperAdmin) && open;
  // A fact that matches a later step (#1155) is offered, never applied: a quiet line under the pills and a
  // hint in the dropdown, only for people who may set the status.
  const statusSuggestion = canSetStatusStep ? suggestStatus(ipas) : null;
  // Finance has it: Finance access alone ticks it, until Filing.
  const canTickFinance = hasFinanceFlow && open;
  const digest = digestIpas(ipas, signerLists);

  // The sign-offs of sections 1, 2 and 3 (stored 1, 3 and 6): what this person may do on each.
  const sectionRights = (section) =>
    signoffRights({
      section,
      sectionState: ipas.signoffSections[section],
      userId: user?.id,
      hasPurchasingFlow,
      lists: signerLists,
      ipasState: ipas.state,
      computationStatus: ipas.computationStatus,
    });

  // Logistics (stored 8): one sign-off by its list; no Submit before it.
  const logisticsRights = {
    canSign:
      open &&
      !ipas.signoffSections[8]?.approved &&
      Boolean(user?.id) &&
      (signerLists?.[IPAS_SIGNER_LIST.LOGISTICS_SIGNED] ?? []).some((member) => member.employeeId === user.id),
  };

  // Section 7: what this person may give, from where it stands.
  const filingRights = section7Rights({
    state: ipas.signoffSections[7],
    userId: user?.id,
    lists: signerLists,
    ipasState: ipas.state,
    costsComplete: isLandedCostFinal(ipas.computationStatus),
  });
  const canReturnSection7 = canSendBackSection7({
    state: ipas.signoffSections[7],
    userId: user?.id,
    lists: signerLists,
    ipasState: ipas.state,
  });
  // `from` is where the move was started, for a failure to show there.
  const giveSignoff = (role, from) => {
    if (role === IPAS_SIGNOFF_ROLE.APPROVED) setFiling({ from });
    else give.mutate({ role, confirm: false, from });
  };

  // The Return dialog's choices: each section the viewer may return or undo, with what it
  // would clear in section 4 (named, so the signer is mindful).
  const filingGiven = [IPAS_SIGNOFF_ROLE.RECEIVED, IPAS_SIGNOFF_ROLE.NOTED, IPAS_SIGNOFF_ROLE.CHECKED]
    .map((role) => {
      const signed = ipas.signoffSections[7][role];
      return signed ? `${IPAS_SIGNOFF_ROLE_LABELS[role]} by ${signed.signedBy?.name ?? "someone"}` : null;
    })
    .filter(Boolean);
  const returnTargets = IPAS_UNDO_APPROVAL_SECTIONS
    .filter((section) => sectionRights(section).returnMode)
    .map((section) => {
      const undo = sectionRights(section).returnMode === "undo";
      return {
        section,
        mode: undo ? "undo" : "return",
        no: ipasSectionNo(section),
        label: ipasSectionLabel(section),
        effect: undo
          ? "Takes back the approval only. Submitted stays, so it waits for an approver again."
          : "Clears Submitted and Approved and tells whoever submitted it.",
        clears: filingGiven.map((line) => `${ipasSectionLabel(7)}: ${line}`),
      };
    });
  if (canReturnSection7) {
    returnTargets.push({
      section: 7,
      mode: "return",
      no: ipasSectionNo(7),
      label: ipasSectionLabel(7),
      effect: `Clears Received, Noted and Checked and tells who gave them. Sections ${ipasSectionLabel(1)}, ${ipasSectionLabel(3)} and ${ipasSectionLabel(6)} stay approved.`,
      placeholder: "What needs fixing before it is filed?",
      clears: [],
    });
  }
  const shownReturnTargets =
    returning?.section == null ? returnTargets : returnTargets.filter((target) => target.section === returning.section);

  // A payment or charge that paid an ask (#1225, #1227): removing it names that ask and says it stays closed.
  const paidAsk =
    removing?.type === "payment" || removing?.type === "charge"
      ? (ipas.payment_asks ?? []).find((ask) => (removing.type === "payment" ? ask.paid_by_payment_id : ask.paid_by_charge_id) === removing.row?.id) ?? null
      : null;

  // Everything the record's header, decider and sections can ask the page to do.
  const on = {
    print: () => startPrint(false),
    printFiling: () => startPrint(true),
    // The one page-level Edit: opens editing at its first section, 1 Order (#581).
    edit: () => openEdit("order"),
    editPurpose: () => setEditing(true),
    hold: () => setHolding(true),
    cancel: () => setCancelling(true),
    reopen: () => setReopening(true),
    editOverride: setOverriding,
    resetOverride: (field) => reset.mutate(field),
    editHeader: setTyping,
    editAmount: () => setTyping(IPAS_HEADER_FIELD.PI_QT_AMOUNT),
    pickFreight: (optionId) => pick.mutate({ freightServiceId: optionId }),
    editAsk: setEditingAsk,
    withdrawAsk: (ask) => withdrawAsk.mutateAsync(ask.id).catch((error) => toast.error(ipasErrorMessage(error))),
    // 2 · Payments, the queue (ADR 0063). A row's own form saves at once; the row leaves when the IPAS is read again.
    recordPaid: async ({ ask = null, reminder = null }, list, values, isPhpPo) => {
      try {
        // A usual charge paid without asking fills its own reminder; anything else is a new payment or charge.
        if (reminder) await ipasService.fillCharge(reminder.id, values);
        else if (list === "charges") sayFileNotSaved(await ipasService.addCharge(id, values));
        else await ipasService.addPayment(id, values, { isPhpPo });
      } catch (error) {
        // Part of it may be stored (a charge is saved before its file): the toast stays even if the row leaves.
        toast.error(ipasErrorMessage(error));
        changed();
        throw error;
      }
      await moneyChanged();
      toast.success(`${ask ? askWhat(ask) : (reminder.kindLabel ?? "The charge")} is paid. It's in 3 · Costs now.`);
    },
    askCharge: async (values) => {
      await ipasService.askForPayment(id, values);
      await moneyChanged();
      toast.success("Payment asked.");
    },
    dropReminder: (charge) => remove.mutate({ type: "reminder", row: charge }),
    addMoney: (list) => {
      setEditRequest({ add: list });
      openEdit("payments");
    },
    editPaid: (rowId) => {
      setEditRequest({ show: rowId });
      openEdit("costs");
    },
    showSection: sections.show,
    removePayment: (payment) => setRemoving({ type: "payment", row: payment }),
    tickSheet: (field, value) => tickSheet.mutate({ field, value }),
    removeCharge: (charge) => setRemoving({ type: "charge", row: charge }),
    tickDocument: (document, side, value) => tick.mutate({ document, side, value }),
    // attach's onError has already toasted the reason; the catch keeps the rejection from escaping.
    attach: (document, file) => attach.mutateAsync({ document, file }).catch(() => {}),
    removeAttachment: (document, file) => detach.mutate({ document, file }),
    suggestDocuments: () => suggest.mutate(),
    removeDocument: setRemovingDocument,
    pickLocation: (optionId) => locate.mutate(optionId),
    stamp: () => stamp.mutate(true),
    clearStamp: () => stamp.mutate(false),
    setComputationStatus: (computationStatus, from) => {
      if (isLandedCostFinal(computationStatus) && notAskedYet(ipas).length > 0) setFinalizing({ computationStatus, from });
      else markComputationStatus(computationStatus, from);
    },
    setSplit: (landedCostSplit) => pick.mutate({ landedCostSplit }),
    setMarkup: (values) => setMarkup.mutate(values),
    prepare: (section, from) => signoff.mutate({ section, role: IPAS_SIGNOFF_ROLE.PREPARED, from }),
    signLogistics: () => signoff.mutateAsync({ section: 8, role: IPAS_SIGNOFF_ROLE.APPROVED }),
    approve: (section, from) => signoff.mutate({ section, role: IPAS_SIGNOFF_ROLE.APPROVED, from }),
    openReturn: (section, from) => setReturning({ section, from }),
    give: giveSignoff,
    signMany: (steps) => signMany.mutateAsync({ steps }),
    signCheck: () => signCheck.mutateAsync(),
    // The last sign-off: read the final form, then file. The files were attached in "Get it ready".
    file: () => give.mutateAsync({ role: IPAS_SIGNOFF_ROLE.APPROVED, confirm: true }),
  };

  const ctx = {
    ipas,
    refresh: refresh.data,
    refreshing: refresh.isFetching,
    can: {
      change: canChange,
      pickLocation: canPickLocation,
      statusStep: canSetStatusStep,
      // Compliance Requirements (#1251): the same people as the IPAS Status, until Filing.
      compliance: canSetStatusStep,
      record: canRecord,
      tickFinance: canTickFinance,
      // Only Purchasing moves the Computation status; section 3's sign-off is the check.
      setDirectDelivery: canSetStatusStep,
      setStatus: (from, to) => open && canSetComputationStatus({ from, to, hasPurchasingFlow }),
      reopen: isSuperAdmin && filed,
      printFiling: filed && ipas.canReadBankDetails,
      // On-Hold (#597), from the More menu: Purchasing access or Finance access, on an open IPAS.
      hold: canHold,
      markup: canSetMarkup,
    },
    onHold: Boolean(digest.figures?.onHold),
    rights: { 1: sectionRights(1), 3: sectionRights(3), 6: sectionRights(6), 7: filingRights, 8: logisticsRights, sendBack7: canReturnSection7 },
    busy: {
      signoff: signoff.isPending || returnSection.isPending || signMany.isPending || signCheck.isPending,
      give: give.isPending || returnSection.isPending,
      print: print.isPending,
    },
    on,
    printedBy: user?.name ?? null,
    viewer: user?.name ?? null,
    failure: failure && { ...failure, dismiss: () => setFailure(null) },
  };
  const journey = journeyFor({
    ipas,
    digest,
    lists: signerLists,
    userId: user?.id,
    can: { purchasing: hasPurchasingFlow && open, change: canChange, record: canRecord, pickLocation: canPickLocation },
  });
  ctx.journey = journey;
  const blocks = buildBlocks(ctx);
  // Editing is in place (#581): the sections show their fields and one bar at the foot saves them.
  // The sign-offs and the filing checklist reuse the section bodies.
  const editNotice = changedBy && (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-a5 bg-amber-3 px-3 py-2 text-sm text-amber-11">
      <span>{changedBy} updated this IPAS. Reload to see the changes.</span>
      <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={reloadChanged}>
        Reload
      </Button>
    </div>
  );
  const editFailure = shownFailure && (
    <InlineError message={shownFailure.message} onRetry={shownFailure.retry} onDismiss={() => setChangeFailure(null)} />
  );

  // The dialog closes on a failure too (its onConfirm catches): the failure then
  // shows inline at the move that started it, with Retry.
  return (
    <>
      <ModalShell
        open
        exitFirst
        onOpenChange={(next) => !next && onClose()}
        size="record"
        crumbs={["IPAS", ipas.number]}
        headerActions={<HeaderActions ctx={ctx} />}
      >
        <div className="space-y-6 pb-2">
          <AskForPaymentDialog
            open={editingAsk !== null}
            onOpenChange={(next) => !next && setEditingAsk(null)}
            number={ipas.number}
            figures={digest.figures}
            only={editingAsk}
            onEdit={(askId, values) => editAsk.mutateAsync({ askId, ...values })}
            onWithdraw={(askId) => withdrawAsk.mutateAsync(askId)}
          />
          <AskForPaymentDialog
            open={askingPayment}
            onOpenChange={setAskingPayment}
            number={ipas.number}
            figures={digest.figures}
            locks={askPurposeLocks(ipas)}
            stopped={accountStopped(ipas)}
            onAsk={(values) => askPayment.mutateAsync(values)}
            onEdit={(askId, values) => editAsk.mutateAsync({ askId, ...values })}
            onWithdraw={(askId) => withdrawAsk.mutateAsync(askId)}
          />
          <RecordHeader reference={ipas.number} name={ipas.supplier} badge={ipasBadge(ipas)} line={ipasLine(ipas)} />

          {/* Top to bottom: the money, then every section as a block that opens in place; Your move is the rail beside them. */}
          {/* Rows: the money summary keeps its own height, the sections row takes whatever the tall rail adds (no gap between them). */}
          {/* Your move: on the page from 1024px (a right rail, or a block above the body when the record is narrow), a button on a tablet, a sticky bottom bar on a phone. */}
          <RecordWithRail
            status={journey.headline}
            mine={journey.mine.length > 0}
            editing={!!editKey}
            rail={<IpasJourney ctx={ctx} digest={digest} journey={journey} onEdit={openEdit} onGoToSignoff={sections.showSignoff} next={nextIpas} />}
          >
            {/* The facts first in the body, so on a tablet the Your move button sits above the pills as on Transmittal and Packing List (#1378). */}
            <div className="space-y-3">
              <PropertyPills
                items={ipasPills(ipas, digest.figures, {
                  // The header Status pill is the dropdown, one status per IPAS: a pick saves at once and is
                  // posted in the Chat. Done is shown but greyed: it comes from filing.
                  ...(canSetStatusStep && ipas.status
                    ? {
                        options: ipasStatusesFor(ipas.source).map((step) => ({
                          value: step,
                          label: IPAS_STATUS_LABELS[step],
                          disabled: saveStatus.isPending || step === IPAS_STATUS.DONE || step === ipas.status,
                          hint:
                            step === IPAS_STATUS.DONE
                              ? "Comes from filing"
                              : step === ipas.status
                                ? "Current"
                                : step === statusSuggestion?.step
                                  ? `Suggested: ${statusSuggestion.because}`
                                  : undefined,
                        })),
                        onChange: (step) => saveStatus.mutate({ step }),
                        footer: ({ close }) => (
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-auto w-full justify-start rounded-lg px-2.5 py-2 text-sm font-normal text-muted-foreground"
                            onClick={() => {
                              close();
                              setStatusGuide(true);
                            }}
                          >
                            What do these mean?
                          </Button>
                        ),
                      }
                    : {}),
                  after: ipas.status ? <IpasStatusGuideButton open={statusGuide} onOpenChange={setStatusGuide} /> : null,
                }, `${location.pathname}${location.search}`).concat(accreditationPill ?? [])}
              />
              {/* The Payment status (ADR 0055), beside the IPAS Status and separate from it. */}
              {digest.figures.paymentStatus && digest.figures.paymentStatus !== "not_due_yet" && (
                // Same label look as the Compliance Requirements and Remark lines, and on their baseline.
                <div className="flex items-baseline gap-2 text-sm text-muted-foreground" data-testid="ipas-record-payment-status">
                  <span className="shrink-0 font-semibold">Payment</span>
                  <IpasPaymentStatusPill figures={digest.figures} withPriority />
                </div>
              )}
              <IpasComplianceLine view={digest.compliance?.view} className="text-sm" />
              {/* The IPAS Status (#597): read from the same IPAS figures as the list, so the two never disagree.
                  Putting it On-Hold is More's item; the dialog it opens lives here. Its empty holder is hidden,
                  so it leaves no blank line above the suggestion. */}
              <div data-testid="ipas-record-status" className="empty:hidden [&:not(:has(:not(:empty)))]:hidden [&>span:empty]:hidden">
                <IpasStatusControl
                  ipas={ipas}
                  figures={digest.figures}
                  canSet={canHold}
                  asking={holding}
                  onAskingChange={setHolding}
                  showPill={false}
                />
                {statusSuggestion && (
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground" data-testid="ipas-status-suggestion">
                    <span>
                      {statusSuggestion.because} Move to {statusSuggestion.label}?
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={saveStatus.isPending}
                      onClick={() => saveStatus.mutate({ step: statusSuggestion.step })}
                    >
                      Move to {statusSuggestion.label}
                    </Button>
                  </p>
                )}
                {ipas.status && <IpasStatusRemark key={ipas.status_remark ?? ""} ipas={ipas} canEdit={canSetStatusStep} />}
                <IpasExpectedArrival ipas={ipas} canSet={canSetStatusStep} />
                {digest.figures.onHoldNote && (
                  <p className="text-xs text-muted-foreground" data-testid="ipas-record-on-hold-note">
                    {digest.figures.onHoldNote}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-2 empty:hidden">
              {!editKey && shownFailure && (
                <InlineError
                  message={shownFailure.message}
                  onRetry={shownFailure.retry}
                  onDismiss={() => setChangeFailure(null)}
                />
              )}
              {cancelled && (
                <div role="status" className="rounded-xl border border-border bg-muted/40 p-3 text-sm">
                  <p className="font-semibold text-foreground">
                    Cancelled {formatDate(ipas.cancelled_at)}
                    {ipas.canceller?.name ? ` by ${ipas.canceller.name}` : ""}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">{ipas.cancel_reason}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    The number {ipas.number} is kept and won&apos;t be used again. {ipas.po_number} can be raised afresh.
                  </p>
                </div>
              )}

              <IpasFiledNotice ipas={ipas} canReopen={isSuperAdmin && filed} onReopen={() => setReopening(true)} />

              <IpasWarnings
                ipas={ipas}
                // A filed IPAS is frozen: a failed Odoo refresh changes nothing there, so it isn't mentioned.
                refresh={filed ? null : refresh.data}
                onRetry={() => refresh.refetch()}
                retrying={refresh.isFetching}
                canMarkChecked={hasPurchasingFlow && open}
              />
            </div>
            <div data-testid="ipas-money-summary-slot" className="min-w-0">
              <MoneySummary digest={digest} onOpen={sections.show} />
            </div>
            <div className="min-w-0">
              <EditableSections
                ctx={ctx}
                blocks={blocks}
                digest={digest}
                open={sections}
                headRef={(key) => (node) => {
                  rowEls.current[key] = node;
                }}
                editKey={editKey}
                onEdit={openEdit}
                onDone={backToPreview}
                canSave={canChange || canRecord || canTickFinance || canSetStatusStep}
                savedCount={savedCount}
                saving={saveAll.isPending}
                onSave={(plan) => saveAll.mutateAsync(plan)}
                onEditPurpose={canChange && !ipas.sors?.length ? on.editPurpose : null}
                onRemoveSaved={(type, row) => setRemoving({ type, row })}
                request={editRequest}
                onRequestHandled={() => setEditRequest(null)}
                onRemoveDocument={setRemovingDocument}
                onSuggest={() => suggest.mutate()}
                notice={editNotice}
                failure={editFailure}
              />
            </div>
            <IpasChat ipasId={id} focusOnMount={chatFocus} />
          </RecordWithRail>
        </div>
      </ModalShell>

      <EditPurposeSorsDialog ipas={ipas} open={editing} onOpenChange={setEditing} />

      <ReturnDialog
        open={returning !== null && shownReturnTargets.length > 0}
        onOpenChange={(next) => !next && setReturning(null)}
        targets={shownReturnTargets}
        initial={returning?.section ?? null}
        onSubmit={(values) => {
          // UI first: the card moves on now; a failure comes back as a page notice with Retry.
          returnSection.mutate(values);
          return Promise.resolve();
        }}
      />

      <FilingDialog
        open={filing !== null}
        onOpenChange={(next) => !next && setFiling(null)}
        ipasId={id}
        number={ipas.number}
        summary={filingSummary(digest)}
        signer={user?.name ? `You sign as ${user.name}.` : null}
        onConfirm={() =>
          give
            .mutateAsync({ role: IPAS_SIGNOFF_ROLE.APPROVED, confirm: true, from: filing?.from })
            .catch(() => {})
        }
      />

      <SendBackDialog
        open={reopening}
        onOpenChange={setReopening}
        title={`Reopen ${ipas.number}?`}
        description={`It returns to open and the sign-offs of section ${ipasSectionLabel(7)} are cleared (the history keeps them). Sections ${ipasSectionLabel(1)}, ${ipasSectionLabel(3)} and ${ipasSectionLabel(6)} stay approved. Filing it again takes section ${ipasSectionLabel(7)} from Received.`}
        placeholder="Why is this filed IPAS being reopened?"
        submitLabel="Reopen"
        busyLabel="Reopening…"
        inlineError
        onSubmit={(reason) => reopen.mutateAsync(reason)}
      />

      <ConfirmDialog
        open={removingDocument !== null}
        onOpenChange={(next) => !next && setRemovingDocument(null)}
        title={`Remove ${removingDocument?.label ?? "this document"}?`}
        description="The row leaves the IPAS, with its attachment. The history keeps what was removed."
        confirmLabel="Remove"
        cancelLabel="Keep it"
        tone="destructive"
        onConfirm={() => removingDocument && removeDocument.mutate(removingDocument)}
      />

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => !next && setRemoving(null)}
        title={removing?.type === "payment" ? "Remove this payment?" : "Remove this charge?"}
        description={`It leaves the IPAS and Landed Cost is worked out again. The history keeps what was removed.${
          paidAsk ? ` It paid this ask: ${askLine(paidAsk, ipas.currency)}. That ask stays closed; ask again if it still needs paying.` : ""
        }`}
        confirmLabel="Remove"
        cancelLabel="Keep it"
        tone="destructive"
        onConfirm={() => removing && remove.mutate(removing)}
      />

      <ConfirmDialog
        open={finalizing !== null}
        onOpenChange={(next) => !next && setFinalizing(null)}
        title="Mark Landed Cost final?"
        description="Nobody asked for these charges yet. If this order doesn't need them, marking it final takes them off the list."
        confirmLabel="Not needed, mark final"
        cancelLabel="Go back"
        onConfirm={() => finalizing && markComputationStatus(finalizing.computationStatus, finalizing.from)}
      >
        <ul className="list-disc space-y-1 pl-5 text-sm text-foreground" aria-label="Not asked yet">
          {notAskedYet(ipas).map((charge) => (
            <li key={charge.id}>{charge.kindLabel ?? "Charge"}</li>
          ))}
        </ul>
      </ConfirmDialog>

      <EditValueDialog
        open={overriding !== null}
        onOpenChange={(open) => !open && setOverriding(null)}
        title={`Override ${IPAS_OVERRIDE_FIELDS[overriding]?.label ?? ""}`}
        description="Your value is kept through every refresh from Odoo. Reset it any time to go back to Odoo's."
        label={IPAS_OVERRIDE_FIELDS[overriding]?.label ?? ""}
        initialValue={overriding ? (ipas.overrides[overriding].value ?? "") : ""}
        odooValue={overriding ? (ipas.overrides[overriding].odoo ?? "blank") : null}
        submitLabel="Override"
        onSubmit={(value) => {
          override.mutate({ field: overriding, value });
          return Promise.resolve();
        }}
      />

      <EditValueDialog
        open={typing !== null}
        onOpenChange={(open) => !open && setTyping(null)}
        title={`Edit ${HEADER_LABELS[typing] ?? ""}`}
        description={
          typing === IPAS_HEADER_FIELD.REMARKS
            ? "Kept in the IPAS history. Remarks are fixed once the IPAS is filed."
            : "What you type is kept; Odoo fills this only while it is blank."
        }
        label={HEADER_LABELS[typing] ?? ""}
        prefix={typing === IPAS_HEADER_FIELD.PI_QT_AMOUNT ? currencyPrefix(ipas.currency) : undefined}
        placeholder={typing === IPAS_HEADER_FIELD.PI_QT_AMOUNT ? "0.00" : undefined}
        initialValue={typingInitialValue(typing, ipas)}
        allowBlank
        onSubmit={(value) => {
          // A half-typed amount is refused here, so the dialog stays for fixing it.
          if (typing === IPAS_HEADER_FIELD.PI_QT_AMOUNT && !parseAmountInput(value).ok) {
            const message = "P.I/QT Amount must be a number.";
            toast.error(message);
            return Promise.reject(new Error(message));
          }
          typeHeader.mutate({ field: typing, value });
          return Promise.resolve();
        }}
      />

      {cancelling && (
        <ModalShell
          open
          onOpenChange={(next) => !next && setCancelling(false)}
          crumbs={["IPAS", ipas.number, "Cancel"]}
          title={`Cancel ${ipas.number}?`}
          cancelLabel="Keep it"
          actions={
            <Button variant="destructive" onClick={() => cancel.mutate()} disabled={cancel.isPending || reason.trim() === ""}>
              Cancel IPAS
            </Button>
          }
        >
          <p className="text-sm text-muted-foreground">
            It stays readable and keeps its number. {ipas.po_number} can then be raised on a new IPAS.
          </p>
          <FieldBox label="Reason" bare>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              placeholder="Why is this IPAS being cancelled?"
            />
          </FieldBox>
        </ModalShell>
      )}
    </>
  );
}

// Every employee reaches the route; the database decides what comes back
// (ipas_can_read), so a non-reader gets the "not found" state.
// The record is a window over the IPAS list, and the URL stays a deep link
// (`?open=<section>` and `?edit=<section>` included). Keyed by the IPAS, so
// "Next IPAS waiting for me" (same route, new id) starts from a clean window:
// no failure, dialog or sign-off from the last IPAS carries over.
export default function IpasPageRoute() {
  const { id } = useParams();
  const close = useRecordClose(LIST_PATH);
  return (
    <>
      <IpasListPage />
      <ProtectedRoute>
        <IpasPage key={id} onClose={close} />
      </ProtectedRoute>
    </>
  );
}
