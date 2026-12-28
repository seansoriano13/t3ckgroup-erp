/** A supplier's lead time as words (#1995): the number of days, and the note beside it. */

/** "1 day", "14 days"; null when no number has been typed. */
export const leadDaysLabel = (days) => (days === null || days === undefined ? null : `${days} ${Number(days) === 1 ? "day" : "days"}`);

/** "21 days · 2 to 3 weeks", "ex stock" or null. A note that only repeats the days is not said twice. */
export function leadTimeText(days, note) {
  const label = leadDaysLabel(days);
  const words = String(note ?? "").trim();
  const repeats = label !== null && words.toLowerCase().replace(/\.$/, "") === label;
  return [label, repeats ? "" : words].filter(Boolean).join(" · ") || null;
}
