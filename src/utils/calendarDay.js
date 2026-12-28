/**
 * Where a Calendar day's Activities sit on its hours: one column for each room
 * and one for "No room", overlapping entries side by side. Times are read in
 * Manila (a fixed UTC+8). Pure, and it never throws: an entry with a missing or
 * backwards time is still placed, so a screen can draw it.
 */

/** The hours the page always shows: 8 AM up to 7 PM. Earlier and later entries stretch them. */
export const DAY_FIRST_HOUR = 8;
export const DAY_LAST_HOUR = 19;

/** The shortest a block is drawn, in minutes, so it can still be read and clicked. */
export const MIN_BLOCK = 30;

/** `entry`'s minutes from Manila midnight of `ymd`, clipped to the day, or null when it is not on that day. */
function minutesOn(entry, ymd) {
  const midnight = Date.parse(`${ymd}T00:00:00+08:00`);
  const minutes = (iso) => (iso ? (Date.parse(iso) - midnight) / 60000 : NaN);
  const start = minutes(entry.starts_at);
  const end = minutes(entry.ends_at);
  const own = entry.manila_date === ymd;
  if (entry.all_day) return own ? { startMin: DAY_FIRST_HOUR * 60, endMin: DAY_LAST_HOUR * 60 } : null;
  if (end > start) {
    if (start >= 1440 || end <= 0) return null;
    return { startMin: Math.max(start, 0), endMin: Math.min(end, 1440), continuesBefore: start < 0, continuesAfter: end > 1440 };
  }
  if (!own) return null;
  const from = Number.isNaN(start) ? DAY_FIRST_HOUR * 60 : Math.min(Math.max(start, 0), 1440 - MIN_BLOCK);
  return { startMin: from, endMin: from + (Number.isNaN(start) ? 60 : MIN_BLOCK) };
}

/** Give each block a `lane` and the number of `lanes` its cluster of overlapping blocks needs. */
function sideBySide(blocks) {
  const sorted = [...blocks].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  let cluster = [];
  let laneEnds = [];
  let clusterEnd = -1;
  const close = () => cluster.forEach((b) => (b.lanes = laneEnds.length));
  for (const b of sorted) {
    // A very short block is drawn MIN_BLOCK tall, so that is what it takes up.
    const end = Math.max(b.endMin, b.startMin + MIN_BLOCK);
    if (b.startMin >= clusterEnd) {
      close();
      cluster = [];
      laneEnds = [];
    }
    const free = laneEnds.findIndex((e) => e <= b.startMin);
    b.lane = free === -1 ? laneEnds.length : free;
    laneEnds[b.lane] = end;
    clusterEnd = Math.max(clusterEnd, end);
    cluster.push(b);
  }
  close();
  return sorted;
}

/**
 * The day `ymd`'s hour grid: `{ startHour, endHour, columns }`. `rooms` are the
 * room names in their order; a column is `{ room, listed, blocks }`, with `room`
 * null for "No room" (always last). A room an entry names that is no longer
 * listed (switched off in Settings) keeps a column of its own with `listed`
 * false. A block is `{ entry, startMin, endMin, lane, lanes, continuesBefore, continuesAfter }`.
 * `entries` are the Activities to place; those not on the day are left out.
 */
export function placeDay(entries, ymd, rooms = []) {
  const placed = [];
  for (const entry of entries) {
    const at = minutesOn(entry, ymd);
    if (at) placed.push({ entry, continuesBefore: false, continuesAfter: false, ...at });
  }
  const unlisted = [...new Set(placed.map((b) => b.entry.venue).filter((v) => v && !rooms.includes(v)))].sort();
  const columns = [...rooms, ...unlisted, null].map((room) => ({
    room,
    listed: rooms.includes(room),
    blocks: sideBySide(placed.filter((b) => (b.entry.venue || null) === room)),
  }));
  return {
    startHour: Math.min(DAY_FIRST_HOUR, ...placed.map((b) => Math.floor(b.startMin / 60))),
    endHour: Math.max(DAY_LAST_HOUR, ...placed.map((b) => Math.ceil(Math.max(b.endMin, b.startMin + MIN_BLOCK) / 60))),
    columns,
  };
}
