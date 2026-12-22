// Odoo Project tags (#1242): analytic accounts in the "Projects" plan, named after
// one S0. Shared by the IPAS copy and the OPEX Report. Pure maths lives in
// projectTagMath.ts so it can be unit tested.

import { callOdoo } from "./odoo.ts";
import { mentionsS0, planColumnFromFields } from "./projectTagMath.ts";

export * from "./projectTagMath.ts";

type Row = Record<string, unknown>;

// The Odoo 19 upgrade renamed the plan "Projects" to "Project" (same id), so both are accepted.
export const PROJECTS_PLAN_NAMES = ["Projects", "Project"];

/** The id of the "Projects" analytic plan, or null if Odoo has none. */
export async function findProjectsPlanId(): Promise<number | null> {
  const plans: Row[] = await callOdoo("account.analytic.plan", "search_read", {
    domain: [["name", "in", PROJECTS_PLAN_NAMES]],
    fields: ["id"],
    limit: 1,
    order: "id asc",
  });
  return plans.length ? (plans[0].id as number) : null;
}

/** The account.analytic.line column that holds a plan (x_plan5_id for Projects today). */
export async function analyticLinePlanColumn(planId: number): Promise<string | null> {
  const fields = await callOdoo("account.analytic.line", "fields_get", { attributes: ["type"] });
  return planColumnFromFields(Object.keys(fields ?? {}), planId);
}

/** An S0's Project tags: accounts in the Projects plan whose name starts with the S0 as a whole word. */
export async function findProjectTags(
  s0: string,
  knownPlanId?: number | null,
): Promise<{ id: number; name: string }[]> {
  // A caller that has already looked the plan up passes it in, saving one Odoo call.
  const planId = knownPlanId === undefined ? await findProjectsPlanId() : knownPlanId;
  if (planId === null) return [];
  const rows: Row[] = await callOdoo("account.analytic.account", "search_read", {
    domain: [["plan_id", "=", planId], ["name", "=ilike", `${s0}%`]],
    fields: ["id", "name"],
  });
  // The ilike is a prefix net; whole-word matching decides (S0663 vs S06637).
  return rows
    .filter((r) => mentionsS0(String(r.name ?? "").split(/\s/)[0], s0))
    .map((r) => ({ id: r.id as number, name: String(r.name ?? "") }));
}
