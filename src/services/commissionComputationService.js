import { supabase } from "../lib/supabase";

// Commission Computations (the Computation tab): a commission worked out by hand and saved. The
// database serves them to the full view only (ADR 0065) and keeps the history of every change.
const COLUMNS =
  "id, number, client_name, project_title, contract_value, project_type, vat_percent, withholding_percent, pool_percent, " +
  "departments, collected_on, released_on, note, created_at, updated_at, maker:employees!created_by(name), " +
  "opportunity_id, sor_reference, sor_link_id";

const fromRow = (row) => ({
  id: row.id,
  number: row.number,
  clientName: row.client_name,
  projectTitle: row.project_title ?? "",
  contractValue: Number(row.contract_value),
  projectType: row.project_type,
  vatPercent: Number(row.vat_percent),
  withholdingPercent: Number(row.withholding_percent),
  poolPercent: Number(row.pool_percent),
  departments: row.departments,
  collectedOn: row.collected_on ?? "",
  releasedOn: row.released_on ?? "",
  note: row.note ?? "",
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  madeBy: row.maker?.name ?? null,
  opportunityId: row.opportunity_id,
  sorReference: row.sor_reference,
  // Null when this viewer may not open the SOR, or it was deleted: then only the reference shows.
  sorLinkId: row.sor_link_id,
});

/** The saved computations, newest first. */
async function list() {
  const { data, error } = await supabase.from("commission_computations").select(COLUMNS).order("number", { ascending: false });
  if (error) throw error;
  return data.map(fromRow);
}

/** One saved computation, or null when it was deleted. */
async function get(id) {
  const { data, error } = await supabase.from("commission_computations").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data && fromRow(data);
}

/** Saves a new computation (`id` null) or the changes to one. Gives back its id. */
async function save(id, values) {
  const { data, error } = await supabase.rpc("commission_save_computation", { p_id: id, p_values: values });
  if (error) throw error;
  return data;
}

async function remove(id) {
  const { error } = await supabase.rpc("commission_delete_computation", { p_id: id });
  if (error) throw error;
}

/** Who made and changed one computation, newest first; `changes` is `[{ field, old, new }]`. */
async function history(id) {
  const { data, error } = await supabase
    .from("commission_computation_events")
    .select("id, action, changes, created_at, actor:employees(name)")
    .eq("computation_id", id)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

/** The company's departments with their Positions: what a new computation starts from. */
async function getDepartments() {
  const { data, error } = await supabase
    .from("commission_departments")
    .select("id, key, name, allocation_percent, positions:commission_positions(id, name, allocation_percent)")
    .order("allocation_percent", { ascending: false })
    .order("name");
  if (error) throw error;
  return data.map((d) => ({
    key: d.key,
    name: d.name,
    percent: Number(d.allocation_percent),
    positions: (d.positions ?? [])
      .map((p) => ({ id: p.id, name: p.name, percent: Number(p.allocation_percent) }))
      .sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name)),
  }));
}

export const commissionComputationService = { list, get, save, remove, history, getDepartments };
