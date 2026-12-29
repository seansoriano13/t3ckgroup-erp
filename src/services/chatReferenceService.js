import { supabase } from "../lib/supabase";
import { likePattern, quoteFilterValue } from "../lib/activityLogSearch";
import { groupTaskReferenceService } from "./groupTaskReferenceService";
import { STAGE_LABELS } from "../constants/sor";
import { IPAS_STATUS_LABELS } from "../constants/ipas";
import { buyingStatus } from "../utils/buyingStatus";
import { transmittalStateLabel } from "../utils/transmittals";
import { isRecordId, recordKeyToItem } from "../utils/recordLink";
import { sorHref } from "../utils/sorLink";

/**
 * References on a chat message (#1958). A message keeps only `{kind, id}` in `metadata.recordRefs`;
 * the number, title and status come from `chat_reference_cards`, read with the viewer's own rights.
 * A Reference never gives access.
 */

export const MAX_REFERENCES = 5;

export const REFERENCE_KINDS = [
  { value: "SOR", label: "SOR" },
  { value: "TASK", label: "Task" },
  { value: "GROUP_TASK", label: "Group Task" },
  { value: "PURCHASE_REQUEST", label: "Purchase Request" },
  { value: "IPAS", label: "IPAS" },
  { value: "TRANSMITTAL", label: "Transmittal" },
  { value: "MEMO", label: "Memo" },
];

export const kindLabel = (kind) => REFERENCE_KINDS.find((k) => k.value === kind)?.label ?? "Record";

export const referenceKey = (kind, id) => `${kind}:${String(id).toLowerCase()}`;

/** What is stored on a message: kind and id, nothing a reader could learn from. */
export const toStoredReferences = (references = []) => references.map(({ kind, id }) => ({ kind, id }));

const GROUP_TASK_WORDS = { HR_PENDING: "HR pending", HR_VERIFIED: "HR verified" };
const sentence = (value) => {
  const words = String(value ?? "").replace(/_/g, " ").toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
};

/** The status words of an open card, in the words its own module uses. */
export function referenceStatusText(card) {
  const { kind, status } = card;
  switch (kind) {
    case "SOR":
      return STAGE_LABELS[status] ?? status ?? "";
    case "PURCHASE_REQUEST": {
      if (status === "waiting") return "Waiting for approval";
      if (status === "declined") return "Declined";
      return buyingStatus((card.item_statuses ?? []).map((s) => ({ status: s })))?.label ?? "No items";
    }
    case "IPAS":
      return status === "cancelled" ? "Cancelled" : (IPAS_STATUS_LABELS[status] ?? sentence(status));
    case "TRANSMITTAL":
      return transmittalStateLabel(status);
    case "MEMO":
      return status === "to_sign" ? "To sign" : status === "signed" ? "Signed" : "Posted";
    default:
      return GROUP_TASK_WORDS[status] ?? sentence(status);
  }
}

/** Where a tap goes: a record window over this screen, or the record's own address. */
export function referenceTarget(kind, id) {
  switch (kind) {
    case "TASK":
    case "GROUP_TASK":
    case "PURCHASE_REQUEST":
      return { window: { id, type: kind } };
    case "SOR":
      return { to: sorHref(id) };
    case "IPAS":
      return { to: `/purchasing/ipas/${id}` };
    case "TRANSMITTAL":
      return { to: `/purchasing/transmittals/${id}` };
    case "MEMO":
      return { to: `/memos?record=${id}` };
    default:
      return null;
  }
}

const WINDOW_KINDS = {
  TASK: "TASK",
  GROUP_TASK: "GROUP_TASK",
  OPPORTUNITY: "SOR",
  OPPORTUNITY_QUICK_VIEW: "SOR",
  PURCHASE_REQUEST: "PURCHASE_REQUEST",
};

/** The record an ERP address points at, or null. Only this app's own addresses count. */
function recordOfUrl(text, origin) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;

  const open = recordKeyToItem(url.searchParams.get("open"));
  if (open && isRecordId(open.id)) return { kind: WINDOW_KINDS[open.type], id: open.id };

  const path = url.pathname.replace(/\/+$/, "");
  const record = url.searchParams.get("record");
  if (path === "/sors" && isRecordId(record)) return { kind: "SOR", id: record };
  if (path === "/memos" && isRecordId(record)) return { kind: "MEMO", id: record };
  const page = path.match(/^\/purchasing\/(ipas|transmittals)\/([^/]+)$/);
  if (page && isRecordId(page[2])) return { kind: page[1] === "ipas" ? "IPAS" : "TRANSMITTAL", id: page[2] };
  return null;
}

/** The first ERP record address in a piece of text: `{ kind, id, url }`, or null. */
export function findRecordLink(text, origin = window.location.origin) {
  for (const url of String(text ?? "").match(/https?:\/\/[^\s<>"]+/g) ?? []) {
    const record = recordOfUrl(url, origin);
    if (record) return { ...record, url };
  }
  return null;
}

const rowsOrThrow = ({ data, error }) => {
  if (error) throw error;
  return data ?? [];
};

const firstLine = (lines) => [...(lines ?? [])].sort((a, b) => a.position - b.position)[0]?.description ?? null;

export const chatReferenceService = {
  /** The cards for every reference in one call: `[{ kind, record_id, state, number, title, status, item_statuses }]`. */
  async cards(references) {
    if (!references.length) return [];
    const pages = [];
    for (let i = 0; i < references.length; i += 200) pages.push(references.slice(i, i + 200));
    const read = await Promise.all(
      pages.map((page) => supabase.rpc("chat_reference_cards", { p_refs: page }).then(rowsOrThrow)),
    );
    return read.flat();
  },

  /** Up to 12 records of one kind, by number or title, with the viewer's own read: `[{ recordId, number, title }]`. */
  async search(kind, term) {
    const q = String(term ?? "").trim();
    if (q.length < 2) return [];
    if (kind === "SOR" || kind === "PURCHASE_REQUEST" || kind === "IPAS") return groupTaskReferenceService.search(kind, q);

    const like = likePattern(q);
    const quoted = quoteFilterValue(like);
    switch (kind) {
      case "TASK": {
        const rows = await supabase
          .from("tasks")
          .select("id, project_title, task_description")
          .neq("status", "DELETED")
          .or(`project_title.ilike.${quoted},task_description.ilike.${quoted}`)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({ recordId: r.id, number: null, title: r.project_title?.trim() || r.task_description }));
      }
      case "GROUP_TASK": {
        const rows = await supabase
          .from("committee_tasks")
          .select("id, title")
          .ilike("title", like)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({ recordId: r.id, number: null, title: r.title }));
      }
      case "TRANSMITTAL": {
        const byLine = await supabase
          .from("transmittal_lines")
          .select("transmittal_id")
          .ilike("description", like)
          .limit(12)
          .then(rowsOrThrow);
        const ids = [...new Set(byLine.map((l) => l.transmittal_id))];
        const rows = await supabase
          .from("transmittals")
          .select("id, number, lines:transmittal_lines(description, position)")
          .or(ids.length ? `number.ilike.${quoted},id.in.(${ids.join(",")})` : `number.ilike.${quoted}`)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({ recordId: r.id, number: r.number, title: firstLine(r.lines) }));
      }
      case "MEMO": {
        const bySubject = await supabase
          .from("memo_versions")
          .select("memo_id")
          .ilike("subject", like)
          .limit(30)
          .then(rowsOrThrow);
        const ids = [...new Set(bySubject.map((v) => v.memo_id))];
        const rows = await supabase
          .from("memos")
          .select("id, number, current_version, versions:memo_versions(version, subject)")
          .or(ids.length ? `number.ilike.${quoted},id.in.(${ids.join(",")})` : `number.ilike.${quoted}`)
          .order("posted_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({
          recordId: r.id,
          number: r.number,
          title: r.versions?.find((v) => v.version === r.current_version)?.subject ?? null,
        }));
      }
      default:
        return [];
    }
  },
};
