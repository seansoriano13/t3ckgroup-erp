import { supabase } from "../lib/supabase";
import { systemAuditLogService } from "./systemAuditLogService";
import { REQUEST_TYPE_KEY } from "../constants/purchaseRequest";

/**
 * The types a Purchase Request is filed under (purchase_request_types). Everyone signed in reads the list; only
 * Purchasing access and Super Admins change it (row level security), and a change the database filters out
 * comes back as an error. Types are never deleted: switching one off stops it being offered for new requests,
 * and requests that already use it keep it.
 *
 * Two types carry a key the code relies on. Project (key "project") is the type of every request raised from an
 * SOR: it can be renamed, never switched off, and is never offered when someone opens a request by hand. Direct
 * (key "direct") is the starting type for requests with no SOR. Every type the business adds is a Direct kind.
 */

const SAME_AS_ANOTHER = (label) => `"${label}" is already on the list.`;
export const TYPE_NAME_MAX = 40;

const byOrder = (a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.label).localeCompare(String(b.label));
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

const logChange = (message, changes) =>
  systemAuditLogService
    .addSystemEvent("SETTINGS", "purchase_request_types", message, { event: "REQUEST_TYPES_UPDATED", changes })
    .catch(console.error);

/** The database's refusal as a plain sentence, without the table name it leads with. */
function plain(error) {
  const message = error?.message ?? "";
  if (/Project type cannot be switched off/i.test(message)) {
    return new Error("Project stays on. Every request raised from an SOR uses it.");
  }
  if (/at least one type .* must stay on/i.test(message)) {
    return new Error("At least one type besides Project has to stay on, so requests can still be opened.");
  }
  if (error?.code === "23505") return new Error("That type is already on the list.");
  return error;
}

function checkedName(label) {
  const name = (label || "").trim();
  if (!name) throw new Error("Type the type's name.");
  if (name.length > TYPE_NAME_MAX) throw new Error(`Keep the name to ${TYPE_NAME_MAX} characters or fewer.`);
  return name;
}

/** Project is the type for SOR requests only; every other type is one a person can pick. */
export const isPickableType = (type) => type?.key !== REQUEST_TYPE_KEY.PROJECT;

export const requestTypeService = {
  /** Every type in display order, switched-off ones included (the settings screen shows them). */
  async list() {
    const { data, error } = await supabase.from("purchase_request_types").select("*");
    if (error) throw error;
    return (data || []).sort(byOrder);
  },

  /** Adds a type to the end of the list. The name is unique ignoring case. */
  async add(label) {
    const name = checkedName(label);
    const current = await requestTypeService.list();
    const clash = current.find((t) => same(t.label, name));
    if (clash) throw new Error(SAME_AS_ANOTHER(clash.label));
    const sort = current.reduce((max, t) => Math.max(max, t.sort ?? 0), 0) + 10;
    const { data, error } = await supabase
      .from("purchase_request_types")
      .insert({ label: name, sort, active: true })
      .select()
      .single();
    if (error) throw plain(error);
    logChange(`Added purchase request type "${name}"`, { added: name });
    return data;
  },

  /** Renames a type. Requests keep their type; they show the new name. */
  async rename(id, label) {
    const name = checkedName(label);
    const current = await requestTypeService.list();
    const clash = current.find((t) => t.id !== id && same(t.label, name));
    if (clash) throw new Error(SAME_AS_ANOTHER(clash.label));
    const before = current.find((t) => t.id === id);
    const { data, error } = await supabase
      .from("purchase_request_types")
      .update({ label: name })
      .eq("id", id)
      .select()
      .single();
    if (error) throw plain(error);
    logChange(`Renamed purchase request type "${before?.label ?? ""}" to "${name}"`, {
      renamed: { from: before?.label, to: name },
    });
    return data;
  },

  /** Switches a type on or off. Never deletes. Project, and the last other type that is on, stay on. */
  async setActive(id, active) {
    const { data, error } = await supabase
      .from("purchase_request_types")
      .update({ active: Boolean(active) })
      .eq("id", id)
      .select()
      .single();
    if (error) throw plain(error);
    logChange(`Switched ${data.active ? "on" : "off"} purchase request type "${data.label}"`, {
      label: data.label,
      active: data.active,
    });
    return data;
  },

  /** Puts the types in the given order (ids, first to last); any not named follow in their old order. */
  async reorder(orderedIds) {
    const current = await requestTypeService.list();
    const known = new Set(current.map((t) => t.id));
    const ids = (orderedIds || []).filter((id) => known.has(id));
    const rest = current.map((t) => t.id).filter((id) => !ids.includes(id));
    const order = [...ids, ...rest];
    const byId = new Map(current.map((t) => [t.id, t]));
    const writes = [];
    order.forEach((id, index) => {
      const sort = (index + 1) * 10;
      if (byId.get(id).sort !== sort) writes.push(supabase.from("purchase_request_types").update({ sort }).eq("id", id));
    });
    const results = await Promise.all(writes);
    const failed = results.find((r) => r.error);
    if (failed) throw plain(failed.error);
    return order;
  },
};
