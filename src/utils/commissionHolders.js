// The days a Position Holder holds a Commission Position (#1900). No start day = from the beginning,
// no end day = still holding, and both days count. The database decides who is paid; these are for
// showing the days and for saying what is wrong before saving.
import { addDays, format } from "date-fns";
import { formatManilaDate, parseManilaDate } from "../lib/manilaDate";

export const holdsOn = ({ startsOn, endsOn }, day) => (!startsOn || startsOn <= day) && (!endsOn || endsOn >= day);

/** "current", "upcoming" or "past" on that day. */
export function holderState(holder, day) {
  if (holdsOn(holder, day)) return "current";
  return holder.startsOn && holder.startsOn > day ? "upcoming" : "past";
}

const dayLabel = (day) => formatManilaDate(parseManilaDate(day));

/** "Jan 1, 2026 to Jun 30, 2026", "from Jan 1, 2026", "until Jun 30, 2026", or "" without days. */
export function holderDays({ startsOn, endsOn }) {
  if (startsOn && endsOn) return `${dayLabel(startsOn)} to ${dayLabel(endsOn)}`;
  if (startsOn) return `from ${dayLabel(startsOn)}`;
  return endsOn ? `until ${dayLabel(endsOn)}` : "";
}

const dayAfter = (day) => format(addDays(parseManilaDate(day), 1), "yyyy-MM-dd");
// Text days compare in order, and "" comes before all of them: the beginning.
const START = "";

/**
 * What stops these holders from being saved, in words, or null. The same rules as
 * commission_set_position_holders: `percent` is null for an even split.
 */
export function holdersProblem(holders) {
  if (holders.some((h) => h.startsOn && h.endsOn && h.endsOn < h.startsOn)) return "The end day can't be before the start day.";
  if (holders.some((h) => h.percent != null && !(h.percent >= 0 && h.percent <= 100))) return "Each percentage must be from 0 to 100.";

  // The people holding it change only on a start day or the day after an end day.
  const days = [...new Set([START, ...holders.map((h) => h.startsOn), ...holders.map((h) => h.endsOn && dayAfter(h.endsOn))])]
    .filter((day) => day != null)
    .sort();
  for (const day of days) {
    const on = holders.filter((h) => (day === START ? !h.startsOn : holdsOn(h, day)));
    const when = day === START ? "" : ` on ${dayLabel(day)}`;
    if (new Set(on.map((h) => h.employeeId)).size !== on.length) return `Name each holder once for the same days. Someone is on the list twice${when}.`;
    const typed = on.filter((h) => h.percent != null);
    if (typed.length === 0) continue;
    if (typed.length !== on.length) return `Give every holder${when} a percentage, or none of them.`;
    const total = typed.reduce((sum, h) => sum + h.percent, 0);
    if (Math.abs(total - 100) > 0.01) return `The percentages${when} add up to ${Number(total.toFixed(3))}%. They must add up to 100%.`;
  }
  return null;
}
