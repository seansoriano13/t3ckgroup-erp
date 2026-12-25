/**
 * Folds a few freshly read SOR rows into the SOR Register list already on screen, so one
 * person's change does not make every open register download the whole list again.
 *
 * `ids` are the SORs a change signal named. `rows` is what the register's own query
 * (same filters, same row-level security) returns for those ids now. An id that comes back
 * replaces its row, or joins the list if it is new to this person. An id that does not come
 * back (deleted, archived to Scratch or Retail, or no longer readable) leaves the list.
 *
 * Order matches getOpportunities: registration date newest first, then created newest first,
 * then id. Postgres puts empty dates first in a descending order, so they go first here too.
 */
export function patchSorList(list, rows, ids) {
  const named = new Set(ids);
  const fresh = new Map(rows.map((row) => [row.id, row]));
  let added = false;

  const next = [];
  for (const row of list) {
    if (!named.has(row.id)) next.push(row);
    else if (fresh.has(row.id)) next.push(fresh.get(row.id));
  }
  const onList = new Set(next.map((row) => row.id));
  for (const row of rows) {
    if (!onList.has(row.id)) {
      next.push(row);
      added = true;
    }
  }
  return added ? next.sort(compareRegisterOrder) : next;
}

const descNullsFirst = (a, b) => {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return a < b ? 1 : -1;
};

export function compareRegisterOrder(a, b) {
  return (
    descNullsFirst(a.registration_date, b.registration_date) ||
    descNullsFirst(a.created_at, b.created_at) ||
    (a.id === b.id ? 0 : a.id < b.id ? -1 : 1)
  );
}
