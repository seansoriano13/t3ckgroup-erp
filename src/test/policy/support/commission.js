/**
 * Commission fixtures for the policy tier (spec #1605). No migration seeds the
 * commission tables, so each file sets its own rates, departments and splits,
 * and puts back whatever was there when it is done.
 */
import { clientFor, ids } from "./cast.js"
import { serviceClient, sql } from "./stack.js"
import { purgeEngine } from "./approvalContract.js"

const TABLES = ["commission_positions", "commission_departments", "commission_splits", "commission_rates"]

const ok = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
export { ok }

const clearAll = async () => {
    for (const table of TABLES) await ok(serviceClient().from(table).delete().not("id", "is", null), `clearing ${table}`)
}

export const RATES = [
    { rate_type: "VAT", percent: 12, effective_from: "2020-01-01" },
    { rate_type: "WITHHOLDING", percent: 8, effective_from: "2020-01-01" },
    { rate_type: "POOL", percent: 1, effective_from: "2020-01-01" },
    { rate_type: "POOL", percent: 2, effective_from: "2026-03-01" },
]

export const DEPARTMENTS = [
    { key: "sales", name: "Sales", allocation_percent: 50 },
    { key: "operations", name: "Operations", allocation_percent: 25 },
    { key: "administration", name: "Administration", allocation_percent: 15 },
    { key: "human_resources", name: "Human Resources", allocation_percent: 5 },
    { key: "finance_accounting", name: "Finance & Accounting", allocation_percent: 5 },
]

const split = (project_type, share_role, percent) => ({ project_type, share_role, percent })
export const SPLITS = [
    split("SSP", "deal_owner", 80),
    split("SSP", "sales_director", 20),
    split("CP", "deal_owner", 60),
    split("CP", "supporting_salesperson", 25),
    split("CP", "sales_director", 15),
    split("STRATEGIC", "deal_owner", 40),
    split("STRATEGIC", "closing_salesperson", 20),
    split("STRATEGIC", "supporting_salesperson", 20),
    split("STRATEGIC", "sales_director", 20),
]

const FINAL_LIST = "commission_final_approvers"
/** The Commission Final Approvers (#1901) by cast key: who decides first, then the second. No key empties a place. */
export async function setFinalApprovers(first, second) {
    await sql().query("delete from public.ipas_signer_lists where list_key = $1", [FINAL_LIST])
    for (const [i, key] of [first, second].entries()) {
        if (key) await ok(serviceClient().from("ipas_signer_lists").insert({ list_key: FINAL_LIST, employee_id: ids[key], place: i + 1 }), "final approver")
    }
}

/** One Final Approver's yes to a whole release: `{ data, error }`. */
export const finalYes = async (key, releaseId, detail = {}) =>
    (await clientFor(key)).rpc("approval_answer", { p_type: "commission_release", p_record: releaseId, p_step: "approve", p_answer: "approved", p_detail: detail })

/** Approves a whole release as both Final Approvers, for a test that only needs an Approved one. */
export async function approveWholeRelease(releaseId, first = "ipasSigner", second = "warehouse") {
    await setFinalApprovers(first, second)
    for (const key of [first, second]) await ok(finalYes(key, releaseId), `${key} approving the release`)
}

/** Teardown for either of the above. */
export async function clearFinalApproval() {
    await setFinalApprovers()
    await serviceClient().from("notifications").delete().like("type", "COMMISSION_RELEASE_APPROVAL%")
    await purgeEngine("commission_release")
}

/** Replaces the commission set-up; returns the function that restores it. */
export async function useCommissionSetup() {
    const before = {}
    for (const table of TABLES) before[table] = await ok(serviceClient().from(table).select("*"), `reading ${table}`)
    await clearAll()
    // No migration seeds the stages; a lost SOR needs this one. Left in place, like seedReferenceData's LEAD.
    await ok(
        serviceClient().from("crm_pipeline_stages").upsert(
            { code: "CLOSED_LOST", label: "Closed Lost", sort_order: 120 },
            { onConflict: "code", ignoreDuplicates: true },
        ),
        "lost stage",
    )
    await ok(serviceClient().from("commission_rates").insert(RATES), "rates")
    await ok(serviceClient().from("commission_departments").insert(DEPARTMENTS), "departments")
    await ok(serviceClient().from("commission_splits").insert(SPLITS), "splits")
    return async () => {
        await clearAll()
        for (const table of [...TABLES].reverse()) {
            if (before[table].length) await ok(serviceClient().from(table).insert(before[table]), `restoring ${table}`)
        }
    }
}
