/** The database's refusal, without the function name it leads with. */
export const refusal = (error) => (error?.message || "Something went wrong.").replace(/^[a-z_]+: /, "");

/**
 * Whether a save failed without the database saying no: it timed out, the connection dropped, or the
 * gateway gave up. The save may have landed all the same (see customFetch in lib/supabase.js), so the
 * person must check before sending it again. The database's own refusal always carries a code, and an
 * error raised before anything was sent is an Error of its own kind (a RangeError, a plain Error).
 */
export const mayHaveSaved = (error) => Boolean(error) && !(error instanceof Error) && !error.code;
