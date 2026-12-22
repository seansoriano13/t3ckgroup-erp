/**
 * Where the database copies live and whether what is in storage is healthy. Pure.
 * Expiry itself is the bucket's lifecycle rule (daily/ 30 days, monthly/ 365 days); the check here
 * only notices when that rule is missing.
 */
const LIMITS = {
  maxAgeHours: 26, // a day, plus two hours for a late cron
  minSizeRatio: 0.7,
  sizeWindowDays: 7,
  dailyKeepDays: 30 + 2,
  monthlyKeepDays: 365 + 3,
}

const HOUR = 3600 * 1000
const DAY = 24 * HOUR

const hoursSince = (time, now) => Math.floor((now - time) / HOUR)
const tooOld = (time, now) => now - time > LIMITS.maxAgeHours * HOUR

/** `20261222T181700Z` */
export const stampFor = (date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "")

export function parseStamp(stamp) {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(stamp)
  return m ? new Date(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6])) : null
}

/** The calendar month in Manila (UTC+8, no daylight saving). */
export const manilaMonth = (date) => new Date(date.getTime() + 8 * HOUR).toISOString().slice(0, 7)

export const copyKeys = (folder, name) => ({ dump: `${folder}/${name}.dump.enc`, manifest: `${folder}/${name}.manifest.enc` })

/** Daily copies with both halves in storage, oldest first. The manifest is uploaded last. */
export function completeDailyCopies(objects) {
  const byKey = new Map(objects.map((o) => [o.key, o]))
  return objects
    .flatMap((object) => {
      const stamp = /^daily\/(\w+)\.dump\.enc$/.exec(object.key)?.[1]
      const time = stamp && parseStamp(stamp)
      return time && byKey.has(copyKeys("daily", stamp).manifest) ? [{ stamp, time, size: object.size }] : []
    })
    .sort((a, b) => a.time - b.time)
}

/**
 * The size the newest copy falls much short of, else null: the largest of the week before it, or the one before.
 * A week, so a second small copy still alarms; a wanted shrink stops alarming once the bigger copies age out.
 */
export function shrunkFrom(copies) {
  const newest = copies.at(-1)
  const previous = copies.at(-2)
  if (!previous) return null
  const week = copies.slice(0, -1).filter((copy) => newest.time - copy.time <= LIMITS.sizeWindowDays * DAY)
  const largest = Math.max(previous.size, ...week.map((copy) => copy.size))
  return newest.size < largest * LIMITS.minSizeRatio ? largest : null
}

/** Sentences safe for a public log; an empty list means healthy. */
export function healthProblems(objects, { filesFinished, now = new Date() }) {
  const problems = []
  const copies = completeDailyCopies(objects)
  const newest = copies.at(-1)

  if (!newest) {
    problems.push("There is no complete daily copy in storage.")
  } else {
    if (tooOld(newest.time, now)) problems.push(`The newest daily copy is ${hoursSince(newest.time, now)} hours old.`)
    const larger = shrunkFrom(copies)
    if (larger) {
      problems.push(`The newest daily copy is much smaller than one of the week before (${newest.size} against ${larger} bytes).`)
    }
  }

  // A month is owed its copy from its first daily one.
  const month = manilaMonth(now)
  const held = new Set(objects.map((o) => o.key))
  const owed = copies.some((copy) => manilaMonth(copy.time) === month)
  if (owed && !Object.values(copyKeys("monthly", month)).every((key) => held.has(key))) {
    problems.push(`This month (${month}) has no complete monthly copy.`)
  }

  if (!filesFinished) {
    problems.push("No run of the files copy has finished successfully.")
  } else if (tooOld(filesFinished, now)) {
    problems.push(`The files copy last finished successfully ${hoursSince(filesFinished, now)} hours ago.`)
  }

  for (const [prefix, days] of [["daily/", LIMITS.dailyKeepDays], ["monthly/", LIMITS.monthlyKeepDays]]) {
    const overdue = objects.filter((o) => o.key.startsWith(prefix) && now - o.lastModified > days * DAY).length
    if (overdue) problems.push(`${overdue} object(s) under ${prefix} are older than ${days} days: check the bucket's lifecycle rules.`)
  }
  return problems
}
