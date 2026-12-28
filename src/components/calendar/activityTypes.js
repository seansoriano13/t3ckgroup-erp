import { ClipboardList, ListChecks, PartyPopper, Users, Wrench } from 'lucide-react';
import { ACTIVITY_COLORS } from '@/constants/activityColors';

/**
 * The four Activity types, each in its own colour. All four ride on kind
 * MEETING; the type is `details.activity_type`. Meeting keeps the original teal.
 *   text     the text colour alone (for buttons that draw their own fill)
 *   soft     the soft fill for a small time button
 *   pending  the dashed-border colour for a pending one
 */
export const ACTIVITY_TYPES = {
  MEETING: { icon: Users, ...ACTIVITY_COLORS.teal, label: 'Meeting' },
  ADMIN_TASK: { icon: ClipboardList, ...ACTIVITY_COLORS.indigo, label: 'Admin Task' },
  OPERATIONS_TASK: { icon: Wrench, ...ACTIVITY_COLORS.orange, label: 'Operations Task' },
  EVENT: { icon: PartyPopper, ...ACTIVITY_COLORS.plum, label: 'Event' },
  GROUP_TASK: { icon: ListChecks, ...ACTIVITY_COLORS.blue, label: 'Group Task' },
};

/**
 * Lays the names and colours HR set in Settings > Activities (#1064) over the four types, in place, so every
 * chip, dot, bar, filter and key that reads ACTIVITY_TYPES follows. `types` is settings.types.
 */
export function applyActivityTypeStyles(types) {
  for (const key of Object.keys(ACTIVITY_TYPES)) {
    const t = types?.[key];
    if (!t) continue;
    ACTIVITY_TYPES[key] = { ...ACTIVITY_TYPES[key], ...(ACTIVITY_COLORS[t.color] ?? ACTIVITY_COLORS.teal), label: t.name };
  }
}
