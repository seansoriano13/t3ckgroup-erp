/**
 * Every row a query matches, read 1,000 at a time.
 *
 * The server returns at most `max_rows` rows per request (supabase/config.toml,
 * 1,000 on hosted Supabase), and a longer list is cut off with no error. This
 * reads page after page until a page comes back short.
 *
 * `buildQuery` must return a fresh query each call, because a query can only
 * be sent once. Give it a stable order (end with a unique column such as `id`),
 * or a row can show on two pages or on none.
 *
 * PAGE_SIZE must not exceed the server's cap, or a capped page would read as
 * the last one.
 */
export const PAGE_SIZE = 1000;

export async function fetchAllRows(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}
