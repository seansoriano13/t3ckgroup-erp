// Pure and runtime-agnostic: the yearly-record edge function's logic, with its
// clients handed in so the frontend test runner can drive it (#1847).
//
// The edge runtime allows little CPU time per request, so one request makes one
// file and then calls the function again for the next. A request that dies
// leaves the run with no sign of life, which the database reports as stopped
// after 5 minutes; making the year again replaces it.

import { buildXlsx, XLSX_MIME } from "./xlsx.js";
import { buildYearlyModule, yearlyModuleName } from "./yearlyRecord.ts";

export const BUCKET = "yearly-records";
/** How long a download link works, in seconds. */
export const LINK_SECONDS = 10 * 60;

export interface YearlyRecordDeps {
  /** Whether the request is this function calling itself (it carries the service-role key). */
  isItself: (authorization: string) => boolean;
  /** Service-role client: reads everything, writes storage, runs the worker's functions. */
  admin: any;
  /** A client acting as whoever sent `authorization`, so the database checks them. */
  caller: (authorization: string) => any;
  /** Keeps a promise running after the response is sent (EdgeRuntime.waitUntil). */
  background: (work: Promise<unknown>) => void;
  /** Calls this function again, for the next file. */
  next: (runId: string) => Promise<unknown>;
}

async function rpc(client: any, fn: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

/** Removes files no record points at any more. A failure leaves them for the next publish. */
async function removeFiles(admin: any, paths: string[] | null) {
  if (!paths?.length) return;
  const { error } = await admin.storage.from(BUCKET).remove(paths);
  if (error) return console.error("yearly-record: could not remove old files", error.message);
  await rpc(admin, "yearly_record_files_removed", { p_paths: paths });
}

/**
 * Every Excel file of the run is made. The run now waits for the PDF job (#1848,
 * scripts/yearly-record/), which needs a browser and publishes the record when done.
 */
async function afterExcel(admin: any, runId: string) {
  await rpc(admin, "yearly_record_excel_done", { p_run_id: runId });
}

/** Makes the run's next file, then asks for the one after it. */
export async function makeNextFile(deps: Pick<YearlyRecordDeps, "admin" | "next">, runId: string) {
  const { admin } = deps;
  const [claim] = (await rpc(admin, "yearly_record_claim", { p_run_id: runId })) ?? [];
  if (!claim) return;
  let more: boolean | null;
  try {
    const { sheets, counts } = await buildYearlyModule(admin, claim.module, claim.year);
    const bytes = buildXlsx({ sheets });
    // The path yearly_record_claim recorded for this file.
    const path = `${runId}/${claim.module}.xlsx`;
    const { error } = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: XLSX_MIME, upsert: true });
    if (error) throw new Error(error.message);
    more = await rpc(admin, "yearly_record_file_done", {
      p_file_id: claim.file_id,
      p_path: path,
      p_row_counts: counts,
      p_bytes: bytes.length,
    });
    // The run stopped while this file was being made: nothing will offer it.
    if (more === null) await removeFiles(admin, [path]);
  } catch (error: any) {
    console.error(`yearly-record: the ${yearlyModuleName(claim.module)} file failed`, error);
    const paths = await rpc(admin, "yearly_record_fail", { p_run_id: runId, p_file_id: claim.file_id, p_error: String(error?.message ?? error) });
    await removeFiles(admin, paths);
    return;
  }
  if (more === true) await deps.next(runId);
  else if (more === false) {
    try {
      await afterExcel(admin, runId);
    } catch (error: any) {
      console.error("yearly-record: could not hand the run to the PDF job", error);
      await removeFiles(admin, await rpc(admin, "yearly_record_fail", { p_run_id: runId, p_file_id: null, p_error: String(error?.message ?? error) }));
    }
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    },
  });

/**
 * `{ action: "run", runId }` makes the run's files (a Super Admin after starting
 * it, or this function calling itself); `{ action: "download", runId, fileId? }`
 * answers links that expire, after the database has written the history line.
 */
export async function handleYearlyRecord(req: Request, deps: YearlyRecordDeps): Promise<Response> {
  if (req.method === "OPTIONS") return json({});
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const { action, runId, fileId } = await req.json().catch(() => ({}) as any);
  if (!runId) return json({ error: "No record named." }, 400);
  const authorization = req.headers.get("Authorization") || "";

  if (action === "run") {
    if (!deps.isItself(authorization)) {
      const { data } = await deps.caller(authorization).rpc("is_super_admin");
      if (data !== true) return json({ error: "Only Super Admins can make a yearly record." }, 403);
    }
    deps.background(makeNextFile(deps, runId));
    return json({ ok: true }, 202);
  }

  if (action === "download") {
    const { data, error } = await deps.caller(authorization).rpc("yearly_record_download", { p_run_id: runId, p_file_id: fileId ?? null });
    if (error) return json({ error: error.message }, error.code === "42501" ? 403 : 400);
    const files = [];
    for (const file of data ?? []) {
      // An Excel file, or a zip of PDFs (#1848): the download keeps the stored file's extension.
      const name = `yearly-record-${file.year}-${file.name}${file.path.slice(file.path.lastIndexOf("."))}`;
      const signed = await deps.admin.storage.from(BUCKET).createSignedUrl(file.path, LINK_SECONDS, { download: name });
      if (signed.error) return json({ error: `The ${file.name} file could not be opened.` }, 500);
      // The path only: the function's own address for Storage is not the browser's on the local stack.
      const url = signed.data.signedUrl;
      files.push({ name, path: url.slice(url.indexOf("/storage/v1/")) });
    }
    return json({ files });
  }

  return json({ error: "Unknown action" }, 400);
}
