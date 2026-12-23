/** The connection to the database being copied, for the two scripts that read it. */
import pg from "pg"

export const isLocal = (dbUrl) => /^(127\.0\.0\.1|localhost)$/.test(new URL(dbUrl).hostname)

export function dbClient(dbUrl) {
  const client = new pg.Client({ connectionString: dbUrl, ssl: isLocal(dbUrl) ? false : { rejectUnauthorized: false } })
  client.on("error", () => {}) // a dropped connection surfaces on the next query
  return client
}
