import { quoteFilterValue } from "./activityLogSearch";

/**
 * Where a Chat's "load older" page starts: the oldest Message already loaded,
 * as `{ at, id }`. Its time alone is not enough. Messages posted in the same
 * instant share a `created_at`, and a page that stops between two of them
 * would skip the rest for good if the next page only asked for older times.
 */
export const chatCursor = (message) => {
  const at = message?.created_at ?? message?.createdAt;
  return at ? { at, id: message.id } : undefined;
};

/** Newest first, with the id breaking ties so pages cut in one fixed order. */
export const newestFirst = (query) =>
  query.order("created_at", { ascending: false }).order("id", { ascending: false });

/**
 * Narrows a newest-first page query to Messages before the cursor: older
 * times, or the same time with a smaller id. A bare timestamp still works.
 */
export function olderThan(query, before) {
  if (!before) return query;
  if (typeof before === "string") return query.lt("created_at", before);
  const at = quoteFilterValue(before.at);
  return query.or(`created_at.lt.${at},and(created_at.eq.${at},id.lt.${before.id})`);
}
