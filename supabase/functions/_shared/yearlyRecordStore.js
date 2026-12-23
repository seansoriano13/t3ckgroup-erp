// Pure and runtime-agnostic: imported by the yearly-record edge function (Deno)
// and by the PDF job in scripts/yearly-record/ (Node). No Deno/Node/browser imports here.

/** The private bucket a yearly record's files are kept in. */
export const BUCKET = "yearly-records";

/** A database function's answer; throws what the database said. */
export async function rpc(client, fn, args) {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Removes files no record points at any more. Answers the error when Storage
 * refuses: the files are then left for the next publish, which asks again.
 */
export async function removeFiles(client, paths) {
  if (!paths?.length) return null;
  const { error } = await client.storage.from(BUCKET).remove(paths);
  if (error) return error;
  await rpc(client, "yearly_record_files_removed", { p_paths: paths });
  return null;
}
