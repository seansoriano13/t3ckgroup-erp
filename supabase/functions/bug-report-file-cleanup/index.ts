// Bug Reports: delete files no report lists (spec #1302, ticket #1304).
//
// Scheduled daily by pg_cron (migration 20261229191500_1304_bug_report_file_cleanup_cron.sql)
// through invoke_cron_edge_function, authenticated by Bearer CRON_SECRET or the
// service-role key (_shared/cronAuth.ts).
//
// Deletes go through the Storage API with the service role: removing
// storage.objects rows in SQL would leave the stored files behind. What is
// deleted, and what never is, is decided in _shared/bugReportFileCleanup.ts.
// The one-year purge of a report's own files stays on the Bug Reports page.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { isAuthorizedCaller } from "../_shared/cronAuth.ts";
import { cleanOrphanFiles, type StoredFile } from "../_shared/bugReportFileCleanup.ts";

const BUCKET = "bug-reports";
const LIST_PAGE = 100;
const REPORT_PAGE = 500;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Every file under `prefix`, folders followed all the way down. A folder has no id. */
async function listFiles(prefix = ""): Promise<StoredFile[]> {
  const found: StoredFile[] = [];
  for (let offset = 0; ; offset += LIST_PAGE) {
    const { data, error } = await admin.storage
      .from(BUCKET)
      .list(prefix, { limit: LIST_PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`Listing ${prefix || "the bucket"} failed: ${error.message}`);
    for (const entry of data ?? []) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.id) found.push({ path, createdAt: entry.created_at });
      else found.push(...(await listFiles(path)));
    }
    if ((data?.length ?? 0) < LIST_PAGE) return found;
  }
}

/**
 * Every report's attachments, the whole table. The API caps a read at max_rows, so
 * page until an empty page comes back instead of trusting the page size: a short
 * read here would delete files a report lists.
 */
async function listReportAttachments(): Promise<unknown[]> {
  const lists: unknown[] = [];
  for (let from = 0; ; ) {
    const { data, error } = await admin
      .from("bug_reports")
      .select("attachments")
      .order("id")
      .range(from, from + REPORT_PAGE - 1);
    if (error) throw new Error(`Reading bug reports failed: ${error.message}`);
    if (!data?.length) return lists;
    lists.push(...data.map((row) => row.attachments));
    from += data.length;
  }
}

async function removeFiles(paths: string[]): Promise<number> {
  const { data, error } = await admin.storage.from(BUCKET).remove(paths);
  if (error) throw new Error(`Removing ${paths.length} files failed: ${error.message}`);
  return data?.length ?? 0;
}

Deno.serve(async (req: Request) => {
  if (
    !isAuthorizedCaller(req.headers.get("Authorization"), {
      cronSecret: Deno.env.get("CRON_SECRET"),
      serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
    })
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await cleanOrphanFiles({ listFiles: () => listFiles(), listReportAttachments, removeFiles }, Date.now());
    console.log(
      `[bug-report-file-cleanup] deleted ${result.deleted} file(s) no report lists ` +
        `(${result.due} due, ${result.checked} in the bucket, ${result.failures.length} failed batch(es))`,
    );
    for (const failure of result.failures) console.error(`[bug-report-file-cleanup] ${failure}`);
    return jsonResponse({ success: result.failures.length === 0, ...result }, result.failures.length ? 500 : 200);
  } catch (err) {
    console.error("[bug-report-file-cleanup] Error:", err);
    return jsonResponse({ success: false, error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
