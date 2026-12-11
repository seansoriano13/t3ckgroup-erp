import { stubRpc } from "@/test/msw/server"
import { db, updateRow } from "@/test/db/store"
import { pgrstError } from "@/test/db/schema"

const rowsOf = (table) => db.internal.rowsOf(table)
const findRow = (table, id) => rowsOf(table).find((row) => row.id === id)

/**
 * Issue #1513: the approval engine's reads and its one answer, for Request approval, on the fake
 * database. A Purchase Request waiting for approval stands in for a waiting Approval; `approver` stands in
 * for being asked at its step, and `mode` for the type's mode. What the engine really enforces (who may
 * answer, the reason, two answers at once) is proven in the policy tier (1509-approval-engine-request).
 */
export function stubApprovalEngineRpcs({ actorId, approver = true, mode = "live", asked = () => true }) {
  const waiting = () =>
    rowsOf("purchase_requests").filter((r) => r.approval_state === "waiting" && !r.deleted_at)

  // Only Request approval is stood in for here; every other type stays off.
  stubRpc("approval_mode", (args) => (args?.p_type === "request_approval" ? mode : "off"))

  stubRpc("approval_waiting_for_me", (args) => {
    if (!approver || mode !== "live") return []
    if (args?.p_type && args.p_type !== "request_approval") return []
    return waiting().map((r) => ({
      approval_id: `approval-${r.id}`,
      type_key: "request_approval",
      type_label: "Request approval",
      record_id: r.id,
      step_key: "approve",
      step_word: "Approve",
      ref: r.pr_number ?? null,
      title: r.title ?? null,
      person_id: r.created_by ?? null,
      person_name: r.created_by ? findRow("employees", r.created_by)?.name ?? null : null,
      opened_at: r.created_at,
      asked: asked(r),
    }))
  })

  stubRpc("approval_for_record", (args) => {
    const r = findRow("purchase_requests", args.p_record)
    if (!r || !r.approval_state) return null
    const answered = r.approval_state !== "waiting"
    return {
      approval_id: `approval-${r.id}`,
      type: "request_approval",
      mode,
      round: 1,
      state: r.approval_state,
      current_step: 1,
      steps: [{ key: "approve", position: 1, word: "Approve", answers: ["approved", "declined"], people_needed: 1 }],
      opened_at: r.created_at,
      can_answer: approver,
      answers: answered
        ? [{ step: "approve", answer: r.approval_state, reason: r.approval_reason ?? null, by_name: findRow("employees", r.approval_by)?.name ?? null, at: r.approval_at }]
        : [],
    }
  })

  stubRpc("approval_answer", (args) => {
    const r = findRow("purchase_requests", args.p_record)
    if (!approver) throw pgrstError("42501", "approval_answer: you are not asked at this step")
    if (args.p_answer === "declined" && !String(args.p_reason || "").trim()) {
      throw pgrstError("22023", "approval_answer: a decline needs a reason")
    }
    updateRow("purchase_requests", r, {
      approval_state: args.p_answer,
      approval_by: actorId,
      approval_at: new Date().toISOString(),
      approval_reason: args.p_answer === "declined" ? args.p_reason : null,
    })
    return { state: args.p_answer }
  })
}
