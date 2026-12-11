import { supabase } from "../lib/supabase";
import { sorHref } from "../utils/sorLink";
import { canvassHref } from "../utils/canvassList";
import { likePattern, quoteFilterValue } from "../lib/activityLogSearch";

/**
 * References on a Group Task made by hand (spec #1596, ticket #1607): links to a Purchase Request, an SOR,
 * an IPAS or a Canvass. A Reference never grants access, so each one is shown with the VIEWER's own read:
 * the record's details come back only when the viewer may read the record. When they may not, the database
 * says only whether the record still exists (`group_task_reference_presence`), so the link can say "you
 * can't open it" or "No longer available" and nothing more.
 */

export const REFERENCE_KIND = {
  PURCHASE_REQUEST: "PURCHASE_REQUEST",
  SOR: "SOR",
  IPAS: "IPAS",
  CANVASS: "CANVASS",
};

export const REFERENCE_KINDS = [
  { value: REFERENCE_KIND.PURCHASE_REQUEST, label: "Purchase Request", article: "A Purchase Request" },
  { value: REFERENCE_KIND.SOR, label: "SOR", article: "An SOR" },
  { value: REFERENCE_KIND.IPAS, label: "IPAS", article: "An IPAS" },
  { value: REFERENCE_KIND.CANVASS, label: "Canvass", article: "A Canvass" },
];

export const REFERENCE_STATE = { OPEN: "open", NO_ACCESS: "no-access", GONE: "gone" };

const kindInfo = (kind) => REFERENCE_KINDS.find((k) => k.value === kind) ?? { label: "Record", article: "A record" };

export const referenceKindLabel = (kind) => kindInfo(kind).label;

/** The words a link shows when its record is not readable by the viewer or is gone. */
export function referenceHiddenText(state, kind) {
  if (state === REFERENCE_STATE.GONE) return "No longer available";
  return `${kindInfo(kind).article} you can't open`;
}

const idsOf = (rows, kind) => rows.filter((r) => r.kind === kind).map((r) => r.record_id);

const cleanTerm = (term) => String(term ?? "").trim();

// IPAS records are told apart by "PO number · purpose" (whichever exist).
const ipasTitle = (r) => [r.po_number, r.purpose].filter(Boolean).join(" · ") || null;

// One value of a search filter: wildcards in the term are escaped (so "_" in TGIPAS_301 is a plain
// character) and the value is double-quoted, so a comma, bracket or quote in a title cannot break the `.or()`.
const likeValue = (q) => quoteFilterValue(likePattern(q));

const rowsOrThrow = ({ data, error }) => {
  if (error) throw error;
  return data ?? [];
};

/** One readable record's display facts per kind, keyed by record id. Only what the viewer's own read returns. */
async function readRecords(rows) {
  const out = new Map();
  const prIds = idsOf(rows, REFERENCE_KIND.PURCHASE_REQUEST);
  const sorIds = idsOf(rows, REFERENCE_KIND.SOR);
  const ipasIds = idsOf(rows, REFERENCE_KIND.IPAS);
  const canvassIds = idsOf(rows, REFERENCE_KIND.CANVASS);

  const [prs, sors, ipas, canvasses] = await Promise.all([
    prIds.length
      ? supabase.from("purchase_requests").select("id, pr_number, title, deleted_at").in("id", prIds).then(rowsOrThrow)
      : [],
    sorIds.length
      ? supabase.from("sales_opportunities").select("id, opportunity_no, project_title, client_name, is_deleted").in("id", sorIds).then(rowsOrThrow)
      : [],
    ipasIds.length ? supabase.from("ipas").select("id, number, purpose, po_number").in("id", ipasIds).then(rowsOrThrow) : [],
    canvassIds.length
      ? supabase.from("request_canvasses").select("id, number, request_id").in("id", canvassIds).then(rowsOrThrow)
      : [],
  ]);

  for (const r of prs) {
    if (!r.deleted_at) out.set(`${REFERENCE_KIND.PURCHASE_REQUEST}:${r.id}`, { number: r.pr_number, title: r.title });
  }
  for (const r of sors) {
    if (!r.is_deleted) out.set(`${REFERENCE_KIND.SOR}:${r.id}`, { number: r.opportunity_no, title: r.project_title || r.client_name });
  }
  for (const r of ipas) out.set(`${REFERENCE_KIND.IPAS}:${r.id}`, { number: r.number, title: ipasTitle(r) });

  if (canvasses.length) {
    const requestIds = canvasses.map((c) => c.request_id).filter(Boolean);
    const requests = requestIds.length
      ? await supabase.from("purchase_requests").select("id, title").in("id", requestIds).then(rowsOrThrow)
      : [];
    const titleOf = new Map(requests.map((r) => [r.id, r.title]));
    for (const c of canvasses) {
      out.set(`${REFERENCE_KIND.CANVASS}:${c.id}`, { number: c.number, title: titleOf.get(c.request_id) ?? null, requestId: c.request_id });
    }
  }
  return out;
}

/** Where a click goes: a window for a Purchase Request, an address for the rest. */
export function referenceTarget(reference) {
  if (reference.state !== REFERENCE_STATE.OPEN) return null;
  switch (reference.kind) {
    case REFERENCE_KIND.PURCHASE_REQUEST:
      return { window: { id: reference.recordId, type: REFERENCE_KIND.PURCHASE_REQUEST } };
    case REFERENCE_KIND.SOR:
      return { to: sorHref(reference.recordId) };
    case REFERENCE_KIND.IPAS:
      return { to: `/purchasing/ipas/${reference.recordId}` };
    case REFERENCE_KIND.CANVASS:
      return reference.requestId ? { to: canvassHref({ requestId: reference.requestId }) } : null;
    default:
      return null;
  }
}

export const groupTaskReferenceService = {
  /**
   * The References of a Group Task, oldest first, each with a `state`: `open` (the viewer can read the
   * record; number and title filled), `no-access` (it exists, the viewer cannot read it) or `gone`.
   */
  async list(taskId) {
    if (!taskId) return [];
    const { data, error } = await supabase
      .from("committee_task_references")
      .select("id, kind, record_id, added_by, added_at")
      .eq("committee_task_id", taskId)
      .order("added_at", { ascending: true });
    if (error) throw error;
    const rows = data ?? [];
    if (!rows.length) return [];

    const readable = await readRecords(rows);
    const unread = rows.filter((r) => !readable.has(`${r.kind}:${r.record_id}`));
    let existing = new Set();
    if (unread.length) {
      const presence = await supabase.rpc("group_task_reference_presence", { p_task_id: taskId });
      if (presence.error) throw presence.error;
      existing = new Set((presence.data ?? []).filter((p) => p.record_exists).map((p) => p.reference_id));
    }

    return rows.map((r) => {
      const facts = readable.get(`${r.kind}:${r.record_id}`);
      const state = facts ? REFERENCE_STATE.OPEN : existing.has(r.id) ? REFERENCE_STATE.NO_ACCESS : REFERENCE_STATE.GONE;
      return {
        id: r.id,
        kind: r.kind,
        recordId: r.record_id,
        addedAt: r.added_at,
        state,
        number: facts?.number ?? null,
        title: facts?.title ?? null,
        requestId: facts?.requestId ?? null,
      };
    });
  },

  /** Records of one kind, by number or title, with the viewer's own read. Up to 12. */
  async search(kind, term) {
    const q = cleanTerm(term);
    if (q.length < 2) return [];
    const like = likePattern(q);
    const quoted = likeValue(q);
    let rows;
    switch (kind) {
      case REFERENCE_KIND.PURCHASE_REQUEST: {
        rows = await supabase
          .from("purchase_requests")
          .select("id, pr_number, title")
          .is("deleted_at", null)
          .or(`pr_number.ilike.${quoted},title.ilike.${quoted}`)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({ recordId: r.id, number: r.pr_number, title: r.title }));
      }
      case REFERENCE_KIND.SOR: {
        rows = await supabase
          .from("sales_opportunities")
          .select("id, opportunity_no, project_title, client_name")
          .eq("is_deleted", false)
          .or(`opportunity_no.ilike.${quoted},project_title.ilike.${quoted},client_name.ilike.${quoted}`)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({ recordId: r.id, number: r.opportunity_no, title: r.project_title || r.client_name }));
      }
      case REFERENCE_KIND.IPAS: {
        rows = await supabase
          .from("ipas")
          .select("id, number, purpose, po_number")
          .or(`number.ilike.${quoted},po_number.ilike.${quoted},purpose.ilike.${quoted}`)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        return rows.map((r) => ({ recordId: r.id, number: r.number, title: ipasTitle(r) }));
      }
      case REFERENCE_KIND.CANVASS: {
        rows = await supabase
          .from("request_canvasses")
          .select("id, number, request_id")
          .ilike("number", like)
          .order("created_at", { ascending: false })
          .limit(12)
          .then(rowsOrThrow);
        const requestIds = rows.map((r) => r.request_id).filter(Boolean);
        const requests = requestIds.length
          ? await supabase.from("purchase_requests").select("id, title").in("id", requestIds).then(rowsOrThrow)
          : [];
        const titleOf = new Map(requests.map((r) => [r.id, r.title]));
        return rows.map((r) => ({ recordId: r.id, number: r.number, title: titleOf.get(r.request_id) ?? null }));
      }
      default:
        return [];
    }
  },

  async add(taskId, kind, recordId) {
    const { data, error } = await supabase.rpc("add_group_task_reference", {
      p_task_id: taskId,
      p_kind: kind,
      p_record_id: recordId,
    });
    if (error) throw error;
    return data;
  },

  async remove(referenceId) {
    const { error } = await supabase.rpc("remove_group_task_reference", { p_reference_id: referenceId });
    if (error) throw error;
  },
};

/** A Group Task an SOR stage created has its own SOR link and chat: it takes no References. */
export const isStageCreatedGroupTask = (task) => Boolean(task?.stage_action_id && task?.opportunity_id);

export const groupTaskReferencesKey = (taskId) => ["group-task-references", taskId];
