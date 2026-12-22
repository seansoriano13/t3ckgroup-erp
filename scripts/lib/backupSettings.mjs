/**
 * Settings and errors for the recovery copy (spec #1829). The job log is public: only a SafeError's
 * message is ever printed, because other errors can carry record text, names or addresses.
 */
export class SafeError extends Error {
  name = "SafeError"
}

export const STORAGE_SETTINGS = ["R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]
export const COPY_SETTINGS = [...STORAGE_SETTINGS, "BACKUP_PASSPHRASE", "PROD_DB_URL"]
export const FILE_SETTINGS = [...COPY_SETTINGS, "PROD_SUPABASE_SERVICE_ROLE_KEY"]

/** Throws, naming every absent setting and never a value, before anything is read. */
export function requireSettings(env, names) {
  const missing = names.filter((name) => !env[name]?.trim())
  if (missing.length) throw new SafeError(`Missing settings: ${missing.join(", ")}. Nothing was read or dumped.`)
  if (names.includes("BACKUP_PASSPHRASE") && env.BACKUP_PASSPHRASE.length < 20) {
    throw new SafeError("BACKUP_PASSPHRASE must be 20 characters or more. Nothing was read or dumped.")
  }
}

/** An error's code (Postgres or Node), safe to print; "" when it has none. */
export const codeOf = (error) => (/^[A-Z0-9_]{2,40}$/.test(error?.code ?? "") ? ` (${error.code})` : "")

export function safeMessage(error) {
  if (error instanceof SafeError) return error.message
  return `Unexpected ${error?.name || "error"}${codeOf(error)}. Details are withheld from the public log.`
}
