// Supplier Accreditation: delete old paper files (spec #1547, ticket #1556).
//
// Scheduled daily by pg_cron (migration 20270120180000_1556_accreditation_file_cleanup.sql) through
// invoke_cron_edge_function, authenticated by Bearer CRON_SECRET or the service-role key
// (_shared/cronAuth.ts).
//
// The database decides what is due (replaced files 30 days after the approval of their replacement,
// a Rejected application's files a year after the rejection); only those paths are deleted, through
// the Storage API with the service role. The rows stay. The bucket is never listed, so uploads that
// were never recorded as a paper are left alone.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { isAuthorizedCaller } from "../_shared/cronAuth.ts";
import { cleanDueFiles, type DueFile } from "../_shared/accreditationFileCleanup.ts";

const BUCKET = "accreditation-papers";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function call(name: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw new Error(`${name} failed: ${error.message}`);
  return data;
}

async function listDue(limit: number): Promise<DueFile[]> {
  const rows = (await call("accreditation_cleanup_due", { p_limit: limit })) ?? [];
  return rows.map((row: { file_id: string; path: string }) => ({ fileId: row.file_id, path: row.path }));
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
    const result = await cleanDueFiles({
      listDue,
      isStillDue: async (fileId) => (await call("accreditation_cleanup_is_due", { p_file_id: fileId })) === true,
      removeObject: async (path) => {
        // A path that is already gone is not an error here, so it counts as removed.
        const { error } = await admin.storage.from(BUCKET).remove([path]);
        if (error) throw new Error(`Removing the file failed: ${error.message}`);
      },
      recordRemoved: async (fileId) => {
        await call("accreditation_cleanup_removed", { p_file_id: fileId });
      },
    });
    console.log(
      `[accreditation-file-cleanup] removed ${result.removed} file(s) ` +
        `(${result.due} due, ${result.skipped} no longer due, ${result.failures.length} failed)`,
    );
    for (const failure of result.failures) console.error(`[accreditation-file-cleanup] ${failure}`);
    return jsonResponse({ success: result.failures.length === 0, ...result }, result.failures.length ? 500 : 200);
  } catch (err) {
    console.error("[accreditation-file-cleanup] Error:", err);
    return jsonResponse({ success: false, error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
