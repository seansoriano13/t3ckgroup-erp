/**
 * Commission fixtures for the policy tier (spec #1605). No migration seeds the
 * commission tables, so each file sets its own rates, departments and splits,
 * and puts back whatever was there when it is done.
 */
import { serviceClient } from "./stack.js"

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
