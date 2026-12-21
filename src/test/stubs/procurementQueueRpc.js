import { stubRpc } from "@/test/msw/server"
import { stubs } from "@/test/msw/postgrest"
import { db, insertRow, updateRow } from "@/test/db/store"
import { pgrstError } from "@/test/db/schema"
import { isClosedStatus } from "@/constants/purchaseRequest"

const rowsOf = (table) => db.internal.rowsOf(table)
const findRow = (table, id) => rowsOf(table).find((row) => row.id === id)

/**
 * Issue #308 — the Procurement Queue's RPCs re-implemented on the fake
 * database's store: `purchase_request_queue` (20261005130900_procurement_queue.sql), and
 * #307's `purchase_request_take` / `purchase_request_set_buyer` with the member they add and the event
 * they post. The fake has no signed-in identity or RLS, so `actorId` stands in
 * for get_employee_id(), every request is readable, and `canManage` stands in
 * for purchase_request_can_manage_members. Who may read and take is proven
 * in the policy tier (44-procurement-queue, 41-purchase-request-chat-and-buyer).
 */
export function stubProcurementQueueRpcs({ actorId, canManage = false, approver = false }) {
  const queueRow = (r) => {
    const sor = findRow("sales_opportunities", r.opportunity_id)
    const stage = sor?.flow_stage_id ? findRow("flow_stages", sor.flow_stage_id) : null
    const buyer = r.buyer_id ? findRow("employees", r.buyer_id) : null
    // purchase_request_types (20270115121000): the fake runs no triggers, so a row seeded without a type has none.
    const type = r.type_id ? findRow("purchase_request_types", r.type_id) : null
    const items = rowsOf("purchase_request_items").filter((i) => i.request_id === r.id)
    const lastMessage = rowsOf("purchase_request_messages")
      .filter((m) => m.request_id === r.id)
      .map((m) => m.created_at)
      .sort()
      .at(-1)
    return {
      id: r.id,
      opportunity_id: r.opportunity_id,
      sales_reference: sor?.sales_reference || sor?.opportunity_no || null,
      project_title: sor?.project_title ?? null,
      pr_number: r.pr_number ?? null,
      title: r.title ?? null,
      stage_name: stage?.name ?? null,
      sor_status: sor?.status ?? null,
      buyer_id: r.buyer_id ?? null,
      buyer_name: buyer?.name ?? null,
      buyer_avatar_path: buyer?.avatar_path ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
      item_count: items.length,
      open_count: items.filter((i) => !isClosedStatus(i.status)).length,
      last_activity_at: [r.updated_at, lastMessage].filter(Boolean).sort().at(-1) ?? null,
      approval_state: r.approval_state ?? null,
      type_id: r.type_id ?? null,
      type_key: type?.key ?? null,
      type_label: type?.label ?? null,
      created_by: r.created_by ?? null,
    }
  }

  stubRpc("purchase_request_queue", (args) =>
    rowsOf("purchase_requests")
      .filter((r) => !args?.p_request_id || r.id === args.p_request_id)
      .map(queueRow)
      .sort((a, b) => String(b.last_activity_at).localeCompare(String(a.last_activity_at))),
  )

  stubRpc("purchase_request_can_manage_members", () => canManage)

  // #1494: the approval read and the approver's answer. `approver` stands in for the Request approver list.
  stubRpc("purchase_request_approval", (args) => {
    const r = findRow("purchase_requests", args.p_request_id)
    if (!r) return null
    return {
      state: r.approval_state ?? null,
      by_id: r.approval_by ?? null,
      by_name: r.approval_by ? findRow("employees", r.approval_by)?.name ?? null : null,
      at: r.approval_at ?? null,
      reason: r.approval_reason ?? null,
      can_answer: approver,
    }
  })
  // The answer goes through the approval engine (#1529); any other type keeps the engine fake registered before.
  const otherAnswer = stubs.rpc.get("approval_answer")
  stubRpc("approval_answer", (args) => {
    if (args.p_type !== "request_approval") return otherAnswer?.(args)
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

  const ensureMember = (requestId, employeeId) => {
    const inside = rowsOf("purchase_request_members").some(
      (m) => m.request_id === requestId && m.employee_id === employeeId,
    )
    if (!inside) {
      insertRow("purchase_request_members", {
        request_id: requestId,
        employee_id: employeeId,
        side: "purchasing",
        added_by: actorId,
      })
    }
  }
  const postBuyerEvent = (requestId, buyerId, previous, content) =>
    insertRow("purchase_request_messages", {
      request_id: requestId,
      author_id: actorId,
      content,
      metadata: { event: "buyer_set", buyer_id: buyerId, previous_buyer_id: previous },
    })

  stubRpc("purchase_request_take", (args) => {
    const request = findRow("purchase_requests", args.p_request_id)
    if (!request) throw pgrstError("P0002", "purchase_request_take: request not found")
    if (request.buyer_id) {
      const name = findRow("employees", request.buyer_id)?.name || "someone else"
      throw pgrstError("22023", `purchase_request_take: ${name} is already the Buyer`)
    }
    const updated = updateRow("purchase_requests", request, { buyer_id: actorId })
    ensureMember(request.id, actorId)
    const name = findRow("employees", actorId)?.name || "Someone"
    postBuyerEvent(request.id, actorId, null, `${name} took the request as Buyer.`)
    return updated
  })

  stubRpc("purchase_request_set_buyer", (args) => {
    const request = findRow("purchase_requests", args.p_request_id)
    if (!request) throw pgrstError("P0002", "purchase_request_set_buyer: request not found")
    const next = args.p_employee_id || null
    const updated = updateRow("purchase_requests", request, { buyer_id: next })
    if (next) ensureMember(request.id, next)
    postBuyerEvent(
      request.id,
      next,
      request.buyer_id ?? null,
      next ? `${findRow("employees", next)?.name || "Someone"} is the Buyer.` : "The request has no Buyer now; it is back in the queue.",
    )
    return updated
  })
}
