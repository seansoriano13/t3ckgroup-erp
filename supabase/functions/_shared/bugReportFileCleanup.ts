// Pure and runtime-agnostic: imported by bug-report-file-cleanup (Deno) and by the
// frontend test runner. No Deno/Node/browser imports here.
//
// Files in the `bug-reports` bucket that no Bug Report lists (spec #1302, ticket
// #1304, tracker B1). Anyone may upload to their own folder, but nobody may delete
// a file under a year old, so a file uploaded without a report, or left behind by a
// send that failed after the upload, stays for good. A daily run deletes those.
//
// What must never happen: deleting a file a report lists (the one-year purge owns
// those), or a file a send is still about to list. The first is the listed set; the
// second is the one-day wait (a send uploads and files its report within seconds).

/** A file must be older than this before it can be deleted. */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** Files removed per Storage API call. */
export const REMOVE_BATCH_SIZE = 100;

export interface StoredFile {
  /** Full path in the bucket: `<employee id>/<uuid>.<ext>`. */
  path: string;
  /** When the file was uploaded, as the Storage API reports it. */
  createdAt?: string | null;
}

/** Every path a report lists, from each report's `attachments` column. */
export function listedPaths(attachmentLists: unknown[]): Set<string> {
  const paths = new Set<string>();
  for (const list of attachmentLists) {
    if (!Array.isArray(list)) continue;
    for (const attachment of list) {
      const path = (attachment as { path?: unknown } | null)?.path;
      if (typeof path === "string" && path.length > 0) paths.add(path);
    }
  }
  return paths;
}

/**
 * The files to delete: older than `minAgeMs` and not in `listed`. A file whose
 * upload time is missing or unreadable is kept, never guessed at.
 */
export function selectUnlistedOldFiles(
  files: StoredFile[],
  listed: Set<string>,
  now: number,
  minAgeMs: number = ORPHAN_MIN_AGE_MS,
): string[] {
  return files
    .filter((file) => {
      if (listed.has(file.path)) return false;
      const uploadedAt = file.createdAt ? Date.parse(file.createdAt) : Number.NaN;
      if (Number.isNaN(uploadedAt)) return false;
      return now - uploadedAt > minAgeMs;
    })
    .map((file) => file.path);
}

export function inBatches<T>(items: T[], size: number = REMOVE_BATCH_SIZE): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

export interface CleanupDeps {
  /** Every file in the bucket. */
  listFiles: () => Promise<StoredFile[]>;
  /** Every report's `attachments` column. Must be the whole table, never a page of it. */
  listReportAttachments: () => Promise<unknown[]>;
  /** Removes the paths and returns how many the Storage API says it removed. */
  removeFiles: (paths: string[]) => Promise<number>;
}

export interface CleanupResult {
  /** Files found in the bucket. */
  checked: number;
  /** Files that were old and unlisted, so due for deletion. */
  due: number;
  /** Files actually removed. */
  deleted: number;
  /** One message per batch the Storage API refused; its files are tried again next run. */
  failures: string[];
}

/**
 * One run. Files are read BEFORE reports on purpose: a report filed after the
 * file list was taken can only list a file that was uploaded after the list, which
 * is not on it. A failure to read either side throws and deletes nothing: an
 * incomplete listed set would delete files a report lists.
 */
export async function cleanOrphanFiles(deps: CleanupDeps, now: number): Promise<CleanupResult> {
  const files = await deps.listFiles();
  const listed = listedPaths(await deps.listReportAttachments());
  const due = selectUnlistedOldFiles(files, listed, now);

  let deleted = 0;
  const failures: string[] = [];
  for (const batch of inBatches(due)) {
    try {
      deleted += await deps.removeFiles(batch);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { checked: files.length, due: due.length, deleted, failures };
}
