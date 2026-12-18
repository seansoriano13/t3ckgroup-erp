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

export async function fetchAllRows(buildQuery, { concurrency = 1 } = {}) {
  const rows = [];
  // The first page is read alone, since most lists fit on it. After a full
  // page, `concurrency` pages are asked for at once: worth it for an RPC that
  // works out its whole result on every call, where each page costs as much
  // as the whole list.
  for (let from = 0, batch = 1; ; batch = Math.max(1, concurrency)) {
    const starts = Array.from({ length: batch }, (_, i) => from + i * PAGE_SIZE);
    const pages = await Promise.all(
      starts.map((start) => buildQuery().range(start, start + PAGE_SIZE - 1)),
    );
    for (const { data, error } of pages) {
      if (error) throw error;
      const page = data ?? [];
      rows.push(...page);
      if (page.length < PAGE_SIZE) return rows;
    }
    from += batch * PAGE_SIZE;
  }
}

/**
 * Ids per request when a read filters on a list of ids. The ids travel in the
 * address, and a few hundred ids pass the server's address length limit, so
 * the whole read fails. 100 ids stay well under it.
 */
export const ID_CHUNK = 100;

/**
 * Every row of a read that filters on `ids`: the ids are sent `ID_CHUNK` at a
 * time and each chunk is read page by page with fetchAllRows. `buildQuery`
 * gets one chunk of ids and must return a fresh, stably ordered query for it.
 */
export async function fetchAllRowsIn(ids, buildQuery) {
  const unique = [...new Set((ids ?? []).filter((id) => id != null))];
  const chunks = [];
  for (let i = 0; i < unique.length; i += ID_CHUNK) chunks.push(unique.slice(i, i + ID_CHUNK));
  const pages = await Promise.all(chunks.map((chunk) => fetchAllRows(() => buildQuery(chunk))));
  return pages.flat();
}

/**
 * A range leave writes one row per day under a shared `leave_group_id`. A read
 * for one period (a month) cut a range that crosses the period's edge, so the
 * request showed and printed with only its in-period days. This adds the
 * missing days of every group the period touched. `buildQuery` must return a
 * fresh query with the same columns as the period read.
 */
export async function withWholeLeaveGroups(rows, buildQuery) {
  const groupIds = rows.map((row) => row.leave_group_id).filter(Boolean);
  if (groupIds.length === 0) return rows;
  const have = new Set(rows.map((row) => row.id));
  const more = await fetchAllRowsIn(groupIds, (chunk) =>
    buildQuery().in('leave_group_id', chunk).order('id', { ascending: true }),
  );
  const extra = [];
  for (const row of more) {
    if (have.has(row.id)) continue;
    have.add(row.id);
    extra.push(row);
  }
  return extra.length ? [...rows, ...extra] : rows;
}
