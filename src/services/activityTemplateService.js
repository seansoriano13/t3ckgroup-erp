import { supabase } from '../lib/supabase';

/**
 * Activity templates (#1593). Plain reads and writes on `activity_templates`; the database's row rules decide who
 * sees, shares, changes and removes (a private template is its owner's alone; a shared one is changed only by HR or a Super Admin).
 */
export const activityTemplateService = {
  /** Every template the viewer may read: their own and the shared ones. */
  async list() {
    const { data, error } = await supabase.from('activity_templates').select('*').order('name');
    if (error) throw new Error(error.message);
    return data ?? [];
  },

  /** `fields` come from templateFields(). A refused save says so in plain words. */
  async create({ ownerId, name, shared = false, fields }) {
    const { data, error } = await supabase
      .from('activity_templates')
      .insert({ ...fields, owner_id: ownerId, name: name.trim(), shared })
      .select('*')
      .single();
    if (error) throw new Error(refusal(error));
    return data;
  },

  /**
   * Changes a template (#1584 review): `fields` (from templateFields()) overwrite what it keeps, `name` renames it.
   * Either may be left out. The database's row rules decide who may.
   */
  async update(id, { name, fields } = {}) {
    const patch = { ...(fields ?? {}), ...(name?.trim() ? { name: name.trim() } : {}) };
    if (!Object.keys(patch).length) return;
    const { data, error } = await supabase.from('activity_templates').update(patch).eq('id', id).select('id');
    if (error || !data?.length) throw new Error(error ? refusal(error) : 'You cannot change this template.');
  },

  async setShared(id, shared) {
    const { data, error } = await supabase.from('activity_templates').update({ shared }).eq('id', id).select('id');
    if (error || !data?.length) throw new Error(error ? refusal(error) : 'You cannot change this template.');
  },

  async remove(id) {
    const { data, error } = await supabase.from('activity_templates').delete().eq('id', id).select('id');
    if (error || !data?.length) throw new Error(error ? refusal(error) : 'You cannot remove this template.');
  },
};

const refusal = (error) => (error.code === '42501' || /row-level security/i.test(error.message) ? 'You cannot do that with this template.' : error.message);
