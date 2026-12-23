import { supabase } from "../lib/supabase";

/**
 * The Accreditation settings (#1554): the Accreditation Documents list and who opens and reviews each
 * group. The database decides who may write (Purchasing access and Super Admins for the list, Super
 * Admins for group access) and writes the history line. A change it filters out comes back as an error.
 * Papers are never deleted: a retired one is no longer asked for, and stays on the applications that
 * have it.
 */

export const PAPER_NAME_MAX = 200;
const byOrder = (a, b) => a.group_no - b.group_no || (a.sort ?? 0) - (b.sort ?? 0) || a.label.localeCompare(b.label);
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function plain(error) {
  if (error?.code === "23505") return new Error("That paper is already on the list.");
  return error;
}

function checkedName(label) {
  const name = (label || "").trim();
  if (!name) throw new Error("Type the paper's name.");
  if (name.length > PAPER_NAME_MAX) throw new Error(`Keep the name to ${PAPER_NAME_MAX} characters or fewer.`);
  return name;
}

/** "not_asked" | "optional" | "required": what one applicant kind is asked. */
export const paperMark = (type, kind) =>
  !type.asked_of?.includes(kind) ? "not_asked" : type.required_for?.includes(kind) ? "required" : "optional";

/** The two columns after one kind's mark changes; other kinds are left as they are. */
export function paperMarks(type, kind, mark) {
  const without = (list) => (list || []).filter((k) => k !== kind);
  return {
    asked_of: mark === "not_asked" ? without(type.asked_of) : [...without(type.asked_of), kind],
    required_for: mark === "required" ? [...without(type.required_for), kind] : without(type.required_for),
  };
}

async function listTypes() {
  const { data, error } = await supabase.from("accreditation_document_types").select("*");
  if (error) throw error;
  return (data || []).sort(byOrder);
}

async function update(id, changes) {
  const { data, error } = await supabase
    .from("accreditation_document_types")
    .update(changes)
    .eq("id", id)
    .select()
    .single();
  if (error) throw plain(error);
  return data;
}

async function refuseClash(label, id) {
  const clash = (await listTypes()).find((t) => t.id !== id && same(t.label, label));
  if (clash) throw new Error(`"${clash.label}" is already on the list.`);
}

const lastSort = (types, group) =>
  types.filter((t) => t.group_no === group).reduce((max, t) => Math.max(max, t.sort ?? 0), 0);

export const accreditationSettingsService = {
  listTypes,

  async add({ label, group_no, asked_of, required_for }) {
    const name = checkedName(label);
    await refuseClash(name);
    const sort = lastSort(await listTypes(), group_no) + 10;
    const { data, error } = await supabase
      .from("accreditation_document_types")
      .insert({ label: name, group_no, asked_of, required_for, expires: false, staff_only: false, has_result: false, sort, active: true })
      .select()
      .single();
    if (error) throw plain(error);
    return data;
  },

  async rename(id, label) {
    const name = checkedName(label);
    await refuseClash(name, id);
    return update(id, { label: name });
  },

  /** Marks, expiry date and on/off. */
  change: update,

  /** Moves a paper to the end of another group. */
  async moveToGroup(id, group_no) {
    return update(id, { group_no, sort: lastSort(await listTypes(), group_no) + 10 });
  },

  /** Swaps a paper with its neighbour in the same group (`by` is -1 or 1). */
  async move(id, by) {
    const types = await listTypes();
    const type = types.find((t) => t.id === id);
    const group = types.filter((t) => t.group_no === type?.group_no);
    const from = group.indexOf(type);
    const to = from + by;
    if (from < 0 || to < 0 || to >= group.length) return;
    const other = group[to];
    // Two equal sorts would swap to nothing, so step past.
    const otherSort = other.sort === type.sort ? type.sort + by : other.sort;
    await update(type.id, { sort: otherSort });
    await update(other.id, { sort: type.sort });
  },

  async listAccess() {
    const { data, error } = await supabase.from("accreditation_group_access").select("*");
    if (error) throw error;
    return data || [];
  },

  async setAccess({ group_no, role, can_open, can_review }) {
    const { data, error } = await supabase
      .from("accreditation_group_access")
      .update({ can_open, can_review })
      .eq("group_no", group_no)
      .eq("role", role)
      .select()
      .single();
    if (error) throw error;
    return data;
  },
};
