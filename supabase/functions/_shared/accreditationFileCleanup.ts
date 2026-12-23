// Pure and runtime-agnostic: imported by accreditation-file-cleanup (Deno) and by the frontend test
// runner. No Deno/Node/browser imports here.
//
// Deleting old accreditation files (spec #1547, ticket #1556). WHICH files are due is decided by the
// database alone (migration 20270129180000); this only deletes those paths, one file at a time, so
// that one refused delete leaves the others done and itself still due for the next run.

/** Files handled in one run. The rest are picked up by the next one. */
export const MAX_FILES_PER_RUN = 100;

export interface DueFile {
  fileId: string;
  /** Full path in the bucket: `<application id>/<uuid>.<ext>`. */
  path: string;
}

export interface CleanupDeps {
  /** The files due now, at most `limit` of them. */
  listDue: (limit: number) => Promise<DueFile[]>;
  /** Asked again just before deleting. */
  isStillDue: (fileId: string) => Promise<boolean>;
  /** Deletes through the Storage API. A file already gone is not an error; anything refused throws. */
  removeObject: (path: string) => Promise<void>;
  /** Marks the file removed and writes the history line. */
  recordRemoved: (fileId: string) => Promise<void>;
}

export interface CleanupResult {
  /** Files the database listed. */
  due: number;
  /** Files deleted (or already gone) and recorded. */
  removed: number;
  /** Files no longer due when asked again. */
  skipped: number;
  /** `<file id>: <why>`. Those files stay due. */
  failures: string[];
}

export async function cleanDueFiles(deps: CleanupDeps): Promise<CleanupResult> {
  const due = await deps.listDue(MAX_FILES_PER_RUN);
  const result: CleanupResult = { due: due.length, removed: 0, skipped: 0, failures: [] };
  for (const file of due) {
    try {
      if (!(await deps.isStillDue(file.fileId))) {
        result.skipped += 1;
        continue;
      }
      await deps.removeObject(file.path);
      await deps.recordRemoved(file.fileId);
      result.removed += 1;
    } catch (err) {
      result.failures.push(`${file.fileId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}
